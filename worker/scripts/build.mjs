// Builds what the Worker needs: the room rules as WebAssembly (pkg/) and the
// web app (public/). Needs Rust with the wasm32-unknown-unknown target and
// wasm-bindgen-cli in the version of core/Cargo.toml.
import { execFileSync } from 'node:child_process'
import { rmSync, readdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(here, '..')
const run = (cmd, args, cwd, env = {}) => execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })

run('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], join(here, 'core'), {
  RUSTFLAGS: '--cfg getrandom_backend="wasm_js"',
})
rmSync(join(here, 'pkg'), { recursive: true, force: true })
run('wasm-bindgen', ['--target', 'web', '--out-dir', 'pkg', '--out-name', 'core', 'core/target/wasm32-unknown-unknown/release/partello_core.wasm'], here)

if (!process.argv.includes('--core')) {
  const pub = join(here, 'public')
  rmSync(pub, { recursive: true, force: true })
  run('npx', ['tsc', '-b'], join(repo, 'web'))
  run('npx', ['vite', 'build', '--outDir', pub, '--emptyOutDir'], join(repo, 'web'))
  for (const f of readdirSync(join(pub, 'assets'))) if (f.endsWith('.map')) rmSync(join(pub, 'assets', f))
  copyFileSync(join(repo, 'docs/openapi.yaml'), join(pub, 'openapi.yaml'))
  // Files served without the Worker. Hashed names never change.
  writeFileSync(
    join(pub, '_headers'),
    '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n',
  )
}
