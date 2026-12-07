import assert from 'node:assert/strict'
import { cp, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { publicFiles, stagePages } from '../tools/stage-pages.mjs'

const app = fileURLToPath(new URL('../app/', import.meta.url))

test('Pages artifact contains only checked app files and matches their bytes', async () => {
  const work = await mkdtemp(join(tmpdir(), 'jiliu-stage-'))
  const target = join(work, 'site')
  const result = await stagePages(target)
  assert.equal(result.fileCount, publicFiles.length)
  assert.match(result.version, /^\d+\.\d+\.\d+$/)
  assert.deepEqual((await readdir(target)).sort(), [...publicFiles])
  for (const name of publicFiles) assert.deepEqual(await readFile(join(target, name)), await readFile(join(app, name)))
  await assert.rejects(stagePages(target), { code: 'EEXIST' })
})

test('Pages refuses unexpected backup data before creating an artifact', async () => {
  const work = await mkdtemp(join(tmpdir(), 'jiliu-private-fixture-'))
  const input = join(work, 'app')
  const target = join(work, 'site')
  await cp(app, input, { recursive: true })
  await writeFile(join(input, 'synthetic-private-backup.json'), '{}')
  await assert.rejects(stagePages(target, input), /allowlist/)
  await assert.rejects(stat(target), { code: 'ENOENT' })
})

test('Pages refuses tampered assets before creating an artifact', async () => {
  const work = await mkdtemp(join(tmpdir(), 'jiliu-broken-fixture-'))
  const input = join(work, 'app')
  const target = join(work, 'site')
  await cp(app, input, { recursive: true })
  await writeFile(join(input, 'style.css'), '/* intentionally altered test file */')
  await assert.rejects(stagePages(target, input), /checksum mismatch/)
  await assert.rejects(stat(target), { code: 'ENOENT' })
})
