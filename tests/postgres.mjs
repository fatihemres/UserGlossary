import EmbeddedPostgres from 'embedded-postgres'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export const member = randomUUID(),
  colleague = randomUUID(),
  translator = randomUUID(),
  outsider = randomUUID()

const MAX_START_ATTEMPTS = 4
const START_TIMEOUT_MS = 30000

export function allocateLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((err) => {
        if (err) reject(err)
        else if (!port) reject(new Error('Failed to allocate a free loopback port'))
        else resolve(port)
      })
    })
  })
}

export function normalizeStartupError(err, port, logs = []) {
  const detail = logs.slice(-20).join('\n').trim()
  const base =
    err instanceof Error
      ? err.message
      : err !== undefined && err !== null && String(err).trim()
        ? String(err)
        : `PostgreSQL exited during startup on 127.0.0.1:${port}`
  return new Error(detail ? `${base}\nPostgreSQL log:\n${detail}` : base, {
    cause: err instanceof Error ? err : undefined,
  })
}

export async function withStartupRetry(startOnce, maxAttempts = MAX_START_ATTEMPTS) {
  let lastError
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await startOnce(attempt)
    } catch (err) {
      lastError = err instanceof Error ? err : normalizeStartupError(err, 0)
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 100 * attempt))
      }
    }
  }
  throw lastError
}

// Windows hosted runners cannot start the embedded server directly. Use
// pg_ctl from the runner installation, never its service or existing data.
async function startInstalled(bin, options) {
  const root = options.databaseDir
  const data = join(root, 'data')
  const file = join(root, 'password')
  const logFile = join(root, 'postgres.log')
  const run = (tool, args) => execFileSync(join(bin, tool), args, { stdio: 'inherit' })
  try {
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
      logFile,
      '-o',
      '-h 127.0.0.1 -p ' + options.port,
    ])
  } catch (err) {
    const log = await readFile(logFile, 'utf8').catch(() => '')
    await rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    const logs = log.trim() ? [log.trim().slice(-2000)] : []
    throw normalizeStartupError(err, options.port, logs)
  }
  return async () => {
    try {
      run('pg_ctl', ['stop', '-D', data, '-m', 'fast', '-w'])
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}

async function stopEmbeddedCluster(cluster, databaseDir) {
  const proc = cluster.process
  if (proc && (proc.exitCode !== null || proc.signalCode !== null)) {
    // Prevent embedded-postgres gracefulShutdown from hanging on an already-exited child.
    cluster.process = undefined
    await rm(databaseDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
    return
  }
  if (proc) {
    await cluster.stop()
  } else {
    await rm(databaseDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

async function startWithTimeout(cluster, port) {
  let timer
  const startPromise = cluster.start()
  startPromise.catch(() => {})
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`PostgreSQL startup timed out after ${START_TIMEOUT_MS}ms on 127.0.0.1:${port}`))
    }, START_TIMEOUT_MS)
    timer.unref?.()
  })
  try {
    await Promise.race([startPromise, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function bootCluster() {
  const databaseDir = await mkdtemp(join(tmpdir(), 'ug-'))
  const port = await allocateLoopbackPort()
  const logs = []
  const recordLog = (entry) => {
    const text = String(entry ?? '').trim()
    if (!text) return
    logs.push(text)
    if (logs.length > 40) logs.shift()
  }
  const options = {
    databaseDir,
    user: 'postgres',
    password: randomUUID(),
    port,
    persistent: false,
    authMethod: 'scram-sha-256',
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1', '-k', ''],
    onLog: recordLog,
    onError: recordLog,
  }
  const cluster = new EmbeddedPostgres(options)
  let stopServer = () => stopEmbeddedCluster(cluster, databaseDir)
  const clients = []
  let stopped = false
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
    if (stopped) return
    stopped = true
    await Promise.allSettled(clients.map((c) => c.end()))
    await stopServer()
  }
  try {
    if (process.env.UG_PG_BIN) {
      stopServer = await startInstalled(process.env.UG_PG_BIN, options)
    } else {
      await cluster.initialise()
      await startWithTimeout(cluster, port)
    }
    const admin = await connect()
    return { admin, connect, stop }
  } catch (err) {
    await stop().catch(() => {})
    throw normalizeStartupError(err, port, logs)
  }
}

// Disposable cluster. Only Supabase's roles and JWT helpers are simulated.
export async function startDatabase(rev1 = false) {
  const { admin, connect, stop } = await withStartupRetry(bootCluster)
  try {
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
