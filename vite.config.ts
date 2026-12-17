import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (key && !/^sb_publishable_[\w-]+$/.test(key))
    throw new Error('Use a Supabase publishable key only.')
  return { plugins: [react()], build: { target: ['chrome110', 'edge110', 'safari16.4'] } }
})
