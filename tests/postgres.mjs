import EmbeddedPostgres from 'embedded-postgres'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomInt, randomUUID } from 'node:crypto'

export const member = randomUUID(),
  colleague = randomUUID(),
  translator = randomUUID(),
  outsider = randomUUID()

// Windows hosted runners cannot start the embedded server directly. Use
// pg_ctl from the runner installation, never its service or existing data.
async function startInstalled(bin, options) {
  const root = options.databaseDir
  const data = join(root, 'data')
  const file = join(root, 'password')
  const run = (tool, args) => execFileSync(join(bin, tool), args, { stdio: 'inherit' })
  await writeFile(file, options.password + '\n', { mode: 0o600 })
  try {
    run('initdb', [
      '-D',
      data,
      '-U',
      options.user,
      '-A',
      options.authMethod,
      '--pwfile=' + file,
      ...options.initdbFlags,
    ])
  } finally {
    await rm(file, { force: true })
  }
  run('pg_ctl', [
    'start',
    '-D',
    data,
    '-w',
    '-l',
    join(root, 'postgres.log'),
    '-o',
    '-h 127.0.0.1 -p ' + options.port,
  ])
  return async () => {
    run('pg_ctl', ['stop', '-D', data, '-m', 'fast', '-w'])
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

// Disposable cluster. Only Supabase's roles and JWT helpers are simulated.
export async function startDatabase(rev1 = false) {
  const options = {
    databaseDir: await mkdtemp(join(tmpdir(), 'ug-')),
    user: 'postgres',
    password: randomUUID(),
    port: randomInt(20000, 49000),
    persistent: false,
    authMethod: 'scram-sha-256',
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1', '-k', ''],
    onLog() {},
    onError() {},
  }
  const cluster = new EmbeddedPostgres(options)
  let stopServer
  if (process.env.UG_PG_BIN) {
    stopServer = await startInstalled(process.env.UG_PG_BIN, options)
  } else {
    await cluster.initialise()
    await cluster.start()
    stopServer = () => cluster.stop()
  }
  const clients = []
  async function connect(id, anonymous = false, database = 'postgres') {
    const client = cluster.getPgClient(database, '127.0.0.1')
    await client.connect()
    clients.push(client)
    if (id !== undefined) {
      await client.query(id ? 'set role authenticated' : 'set role anon')
      await client.query("select set_config('request.jwt.claims',$1,false)", [
        JSON.stringify({ sub: id, is_anonymous: anonymous }),
      ])
    }
    return client
  }
  async function stop() {
    await Promise.all(clients.map((c) => c.end()))
    await stopServer()
  }
  try {
    const admin = await connect()
    await admin.query(`
      create role authenticated nologin;
      create role anon nologin;
      create schema auth;
      create table auth.users(id uuid primary key);
      create function auth.jwt() returns jsonb language sql stable as
        $$select current_setting('request.jwt.claims',true)::jsonb$$;
      create function auth.uid() returns uuid language sql stable as
        $$select (auth.jwt()->>'sub')::uuid$$;
      grant usage on schema auth to authenticated, anon;
      alter default privileges in schema public grant all on tables to authenticated, anon;
      alter default privileges in schema public grant execute on functions to authenticated, anon;
    `)
    await admin.query(
      await readFile(new URL('../supabase/migrations/202612170001_core.sql', import.meta.url), 'utf8'),
    )
    await admin.query(
      await readFile(
        new URL('../supabase/migrations/202612170002_management.sql', import.meta.url),
        'utf8',
      ),
    )
    await admin.query(
      await readFile(
        new URL('../supabase/migrations/202612170003_import_order.sql', import.meta.url),
        'utf8',
      ),
    )
    const upgrade = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612170004_integrity.sql', import.meta.url),
          'utf8',
        ),
      )
    const release = async () =>
      admin.query(
        await readFile(new URL('../supabase/migrations/202612170005_sync.sql', import.meta.url), 'utf8'),
      )
    const safeupdate = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612210006_safeupdate.sql', import.meta.url),
          'utf8',
        ),
      )
    const v2Terminology = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612220007_v2_terminology.sql', import.meta.url),
          'utf8',
        ),
      )
    const v2M23 = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612230008_v2_m23_merge_and_pairs.sql', import.meta.url),
          'utf8',
        ),
      )
    const v2Rbac = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612230009_v2_rbac_and_users.sql', import.meta.url),
          'utf8',
        ),
      )
    const v2Rpcs = async () =>
      admin.query(
        await readFile(
          new URL('../supabase/migrations/202612230010_v2_rpcs_and_version_gate.sql', import.meta.url),
          'utf8',
        ),
      )
    const v2PermissionsAndAudit = async () =>
      admin.query(
        await readFile(
          new URL(
            '../supabase/migrations/202612230011_v2_m24_permissions_and_audit.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    const v2DetailedAudit = async () =>
      admin.query(
        await readFile(
          new URL(
            '../supabase/migrations/202612230012_v2_m24_detailed_audit.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    const v2SecurityHardening = async () =>
      admin.query(
        await readFile(
          new URL(
            '../supabase/migrations/202612230013_v2_m25_security_hardening.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    const v2BatchPerf = async () =>
      admin.query(
        await readFile(
          new URL(
            '../supabase/migrations/202612230014_v2_m25_batch_performance.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    const v2SnapshotPerf = async () =>
      admin.query(
        await readFile(
          new URL(
            '../supabase/migrations/202612230015_v2_m25_snapshot_and_rls_performance.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      )
    if (!rev1) {
      await upgrade()
      await release()
      await safeupdate()
      await v2Terminology()
      await v2M23()
      await v2Rbac()
      await v2Rpcs()
      await v2PermissionsAndAudit()
      await v2DetailedAudit()
      await v2SecurityHardening()
      await v2BatchPerf()
      await v2SnapshotPerf()
    }
    await admin.query('insert into auth.users values ($1),($2),($3),($4)', [
      member,
      colleague,
      translator,
      outsider,
    ])
    if (rev1) {
      await admin.query('insert into public.provisioned_members(user_id) values ($1),($2)', [
        member,
        colleague,
      ])
    } else {
      await admin.query(
        `insert into public.provisioned_members(user_id, active, role, display_name)
         values ($1, true, 'admin', 'Alex Morgan'),
                ($2, true, 'project_manager', 'Deniz Kaya'),
                ($3, true, 'translator', 'Elena Papadopoulou')`,
        [member, colleague, translator],
      )
    }
    return {
      admin,
      connect,
      stop,
      upgrade,
      release,
      safeupdate,
      v2Terminology,
      v2M23,
      v2Rbac,
      v2Rpcs,
      v2PermissionsAndAudit,
      v2DetailedAudit,
      v2SecurityHardening,
      v2BatchPerf,
      v2SnapshotPerf,
    }
  } catch (error) {
    await stop()
    throw error
  }
}
