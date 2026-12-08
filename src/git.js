import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'

// Thin wrapper over the git CLI for the theme folder. Arguments are always passed
// as an array (never through a shell), and git never prompts for input.

export class GitError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

function run(cwd, args, { allowCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
        if (err && err.code === 'ENOENT') return reject(new GitError('git is not installed', 500))
        if (!allowCodes.includes(code)) return reject(new GitError((stderr || stdout || err.message).trim() || 'git failed'))
        resolve(stdout)
      },
    )
  })
}

async function repoRoot(themeDir) {
  try {
    return (await run(themeDir, ['rev-parse', '--show-toplevel'])).trim()
  } catch {
    return null
  }
}

/** Branch, upstream, ahead/behind and changed files, as paths relative to the theme folder. */
export async function gitStatus(themeDir) {
  const root = await repoRoot(themeDir)
  if (!root) return { repo: false }
  const out = await run(themeDir, ['status', '--porcelain=v1', '-b', '--untracked-files=all', '--', '.'])
  const lines = out.split('\n').filter(Boolean)
  const head = lines.shift() || ''
  const m = head.match(/^## (?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.*)\])?/)
  const ahead = Number((m && m[3] && m[3].match(/ahead (\d+)/) || [])[1] || 0)
  const behind = Number((m && m[3] && m[3].match(/behind (\d+)/) || [])[1] || 0)
  // git reports real paths, so resolve symlinks (macOS /var -> /private/var) before comparing.
  const prefix = path.relative(root, realpathSync(path.resolve(themeDir)))
  const files = lines.map((l) => {
    let file = l.slice(3)
    if (file.includes(' -> ')) file = file.split(' -> ')[1]
    file = file.replace(/^"|"$/g, '')
    const rel = prefix && file.startsWith(prefix + '/') ? file.slice(prefix.length + 1) : file
    return { path: rel, status: l.slice(0, 2).trim() || '?' }
  })
  return { repo: true, root, branch: m ? m[1] : '', upstream: m && m[2] ? m[2] : null, ahead, behind, files }
}

function checkFiles(themeDir, files) {
  if (!Array.isArray(files) || !files.length) throw new GitError('Choose at least one file')
  const root = path.resolve(themeDir)
  for (const f of files) {
    if (typeof f !== 'string' || !f || f.startsWith('-') || !path.resolve(root, f).startsWith(root + path.sep)) {
      throw new GitError(`Not a file in this theme: ${f}`)
    }
  }
}

export async function gitDiff(themeDir, file) {
  checkFiles(themeDir, [file])
  const tracked = await run(themeDir, ['ls-files', '--error-unmatch', '--', file]).then(() => true, () => false)
  if (tracked) return run(themeDir, ['diff', 'HEAD', '--', file])
  return run(themeDir, ['diff', '--no-index', '--', '/dev/null', file], { allowCodes: [0, 1] })
}

export async function gitCommit(themeDir, { files, message }) {
  checkFiles(themeDir, files)
  const msg = String(message || '').trim()
  if (!msg) throw new GitError('Write a commit message')
  await run(themeDir, ['add', '--', ...files])
  await run(themeDir, ['commit', '-m', msg, '--', ...files])
  return gitStatus(themeDir)
}

export async function gitPush(themeDir) {
  try {
    await run(themeDir, ['push'])
  } catch (err) {
    if (!/no upstream branch|--set-upstream/.test(err.message)) throw err
    await run(themeDir, ['push', '--set-upstream', 'origin', 'HEAD'])
  }
  return gitStatus(themeDir)
}

export async function gitPull(themeDir) {
  await run(themeDir, ['pull', '--ff-only'])
  return gitStatus(themeDir)
}
