import { expect, test } from 'claude-code/testing'

import { answerText, answeredBlock, blueprintName, collectAnswers, isBlueprintFile, keepAnswers, present, viewError, viewOwner } from '../hooks/show'
import { SHOW_CASES } from './fixtures/show-cases'

const HOME = '/home/me'

test('each shared case gets the answer cockpit mcp is held to as well', async () => {
  for (const c of SHOW_CASES) expect([c.name, viewError(c.spec) ?? null]).toEqual([c.name, c.error])
})
const DIR = `${HOME}/.cache/cockpit/show`
const ran = (exitCode: number, stdout = '') => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

test('a compare block shows in a pane as well as in the browser', async () => {
  const blocks = [{ type: 'compare', before: '/tmp/before.png', after: 'https://example.com/after.png' }]
  expect(viewError({ pane: 'header', title: 'Header', blocks })).toBe(undefined)
  expect(viewError({ pane: 'header', title: 'Header', placement: 'browser', blocks })).toBe(undefined)
  expect(viewError({ pane: 'header', title: 'Header', blocks: [{ type: 'compare', before: 'before.png', after: '/a.png' }] })).toContain('absolute path')
})

test('a diff line comment reads as the person speaking', async () => {
  const comment = { block: 0, type: 'comment', value: { path: 'src/quota.rs', line: 3, text: 'keep 100 for pro' }, label: 'src/quota.rs:3' }
  expect(answerText('quota', comment, { type: 'diff' })).toBe('In the quota pane I commented on src/quota.rs:3: keep 100 for pro')
  const pick = { block: 1, type: 'choice', value: 'free', label: 'Free' }
  expect(answerText('quota', pick, { type: 'choice', prompt: 'Which plan?' })).toBe('In the quota pane I picked "Free" for: Which plan.')
  const review = { block: 0, type: 'review', value: { comments: [] }, label: '1) src/quota.rs:3: keep 100 2) src/plan.rs:9: rename' }
  expect(answerText('quota', review, { type: 'diff' })).toBe('In the quota pane I commented on the diff: 1) src/quota.rs:3: keep 100 2) src/plan.rs:9: rename')
})

test('each comment reaches the session and leaves the diff as it was', async () => {
  const spec = { title: 'Diff', at: Date.now(), session: 's1', blocks: [{ type: 'diff', patch: 'diff --git a/x b/x' }] }
  const files = new Map<string, string>([[`${DIR}/quota.json`, JSON.stringify(spec)]])
  const comment = (line: number, text: string) => JSON.stringify({ block: 0, type: 'comment', value: { path: 'x', line, text }, label: `x:${line}`, at: line })
  const written: string[] = []
  const said: string[] = []
  // Just what collectAnswers reaches for: files, rm, and the prompt.
  const fake = {
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    fs: {
      read: async (path: string) => {
        const content = files.get(path)
        if (content === undefined) throw new Error('ENOENT')
        return content
      },
      write: async (path: string) => void written.push(path),
      list: async () => [...files.keys()].map(path => ({ name: path.slice(DIR.length + 1), kind: 'file', size: 1, mtimeMs: 1, isLink: false })),
    },
    process: {
      run: async (argv: string[]) => {
        if (argv[0] === 'rm') files.delete(argv[2]!)
        return ran(0)
      },
    },
    prompt: { submit: async ({ text }: { text: string }) => void said.push(text) },
  } as unknown as Parameters<typeof collectAnswers>[0]

  files.set(`${DIR}/quota.0.answer`, comment(1, 'first'))
  await collectAnswers(fake, 's1')
  files.set(`${DIR}/quota.0.answer`, comment(2, 'second'))
  await collectAnswers(fake, 's1')

  expect(said).toEqual(['In the quota pane I commented on x:1: first', 'In the quota pane I commented on x:2: second'])
  expect(written.filter(p => p.endsWith('quota.json'))).toEqual([])
  expect(files.has(`${DIR}/quota.0.answer`)).toBe(false)
})

test('a view shown again keeps the answers its questions got, wherever they moved', async () => {
  const pick = (prompt: string) => ({ type: 'choice', prompt, options: [{ label: 'a' }, { label: 'b' }] })
  const before = [{ ...pick('Colour?'), answered: 'a' }, { type: 'confirm', summary: 'Ship?', id: 's', answered: 'Confirm' }]
  const again = keepAnswers([pick('Size?'), pick('Colour?'), { type: 'confirm', summary: 'Ship now?', id: 's' }, { type: 'confirm', summary: 'Ship?' }], before)
  expect(again.map(b => b.answered)).toEqual([undefined, 'a', 'Confirm', undefined])
  expect(keepAnswers([{ type: 'choice', prompt: 'Colour?', options: [{ label: 'c' }] }], before)[0]!.answered).toBe(undefined)
  const answer = { block: 0, type: 'choice', value: 'b', label: 'b', asked: 'Colour?', id: null }
  expect(answeredBlock(again, answer)).toBe(1)
  expect(answeredBlock([pick('Gone?')], answer)).toBe(undefined)
  expect(answeredBlock(again, { block: 2, type: 'comment', value: {}, label: 'x' })).toBe(2)
  expect(answerText('q', answer, pick('Size?'))).toBe('In the q pane I picked "b" for: Colour.')
})

test('an answer the session could not take stays and goes on a later tick, then marks its question', async () => {
  const blocks = [{ type: 'markdown', text: 'new' }, { type: 'choice', prompt: 'Colour?', options: [{ label: 'a' }, { label: 'b' }] }]
  const files = new Map<string, string>([[`${DIR}/ask.json`, JSON.stringify({ title: 'Ask', at: Date.now(), session: 's1', blocks })]])
  files.set(`${DIR}/ask.0.answer`, JSON.stringify({ block: 0, type: 'choice', value: 'b', label: 'b', asked: 'Colour?', id: null, at: Date.now() / 1000 }))
  const said: string[] = []
  let isBusy = true
  let mtime = 1
  const fake = {
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    fs: {
      read: async (path: string) => {
        const content = files.get(path)
        if (content === undefined) throw new Error('ENOENT')
        return content
      },
      write: async (path: string, body: string) => void files.set(path, body),
      list: async () => [...files.keys()].map(path => ({ name: path.slice(DIR.length + 1), kind: 'file', size: 1, mtimeMs: mtime++, isLink: false })),
    },
    process: {
      run: async (argv: string[]) => {
        if (argv[0] === 'rm') files.delete(argv[2]!)
        return ran(0)
      },
    },
    prompt: {
      submit: async ({ text }: { text: string }) => {
        if (isBusy) throw new Error('the prompt did not enter the session')
        said.push(text)
      },
    },
  } as unknown as Parameters<typeof collectAnswers>[0]

  await collectAnswers(fake, 's1')
  expect(files.has(`${DIR}/ask.0.answer`)).toBe(true)
  isBusy = false
  await collectAnswers(fake, 's1')
  expect(said).toEqual(['In the ask pane I picked "b" for: Colour.'])
  expect(files.has(`${DIR}/ask.0.answer`)).toBe(false)
  expect(JSON.parse(files.get(`${DIR}/ask.json`)!).blocks.map((b: { answered?: string }) => b.answered)).toEqual([undefined, 'b'])
})

test('a blueprint is one Mermaid flowchart per view, named after its session', async () => {
  const plan = { type: 'blueprint', text: '---\ntitle: Quota limits\n---\nflowchart TD\n  A[Read limits] --> B[Count calls]\n  class A done' }
  expect(viewError({ pane: 'blueprint', title: 'Plan', blocks: [plan] })).toBe(undefined)
  expect(viewError({ pane: 'blueprint', title: 'Plan', blocks: [{ type: 'blueprint', text: 'sequenceDiagram\n A->>B: hi' }] })).toContain('flowchart')
  expect(viewError({ pane: 'blueprint', title: 'Plan', blocks: [plan, plan] })).toContain('one blueprint')
  expect(viewError({ pane: 'blueprint', title: 'Plan', placement: 'browser', blocks: [plan] })).toContain('in a pane')
  expect(blueprintName('blueprint', '3F2A1C9D-0000-4000-8000-000000000000')).toBe('blueprint-3f2a1c9d')
  const fake = { env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) } } as unknown as Parameters<typeof isBlueprintFile>[0]
  expect(await isBlueprintFile(fake, `${DIR}/blueprint-3f2a1c9d.mmd`)).toBe(true)
  expect(await isBlueprintFile(fake, `${DIR}/../config.mmd`)).toBe(false)
  expect(await isBlueprintFile(fake, `${HOME}/repo/plan.mmd`)).toBe(false)
})

test('a click on a blueprint box reads as a change request about it', async () => {
  const ask = { block: 0, type: 'blueprint', value: { node: 'B', label: 'Count calls', text: 'count per org, not per user' }, label: 'Count calls' }
  expect(answerText('blueprint-3f2a1c9d', ask, { type: 'blueprint' })).toBe('In the blueprint, about «Count calls» (box B): count per org, not per user')
})

test("a view is its app terminal's, else the driven session's whose key its environment holds", async () => {
  const withEnv = (key: string | undefined) => ({ env: { get: async (name: string) => (name === 'COCKPIT_SESSION_KEY' ? key : undefined) } }) as unknown as Parameters<typeof viewOwner>[0]
  const app = { frontend: 'app', terminal: 't42', paneId: 'p1' } as unknown as Parameters<typeof viewOwner>[1]
  expect(await viewOwner(withEnv('claude:1794-0'), app)).toBe('t42')
  expect(await viewOwner(withEnv('claude:1794-0'), undefined)).toBe('claude:1794-0')
  expect(await viewOwner(withEnv('claude:1794-0/../x'), undefined)).toBe(undefined)
  expect(await viewOwner(withEnv(undefined), undefined)).toBe(undefined)
})

test('an app view is told its own pane, so hiding it never closes another', async () => {
  const done: string[][] = []
  const fake = {
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    fs: { stat: async () => Promise.reject(new Error('ENOENT')), read: async () => Promise.reject(new Error('ENOENT')), write: async () => {} },
    session: { id: async () => 's1' },
    process: {
      run: async (argv: string[]) => {
        done.push(argv)
        return ran(0, '{"pane":"w1:t2:p7"}')
      },
    },
  } as unknown as Parameters<typeof present>[0]
  const here = { pane: 'app:t1', tab: 'tab', space: 'space', frontend: 'app', terminal: 't1', paneId: 'p1' } as const
  await present(fake, 'quota', { title: 'Quota', at: 1, session: 's1', blocks: [{ type: 'markdown', text: 'x' }] }, here)
  expect(done.some(argv => argv.includes('cockpit.show:pane:quota:w1:t2:p7'))).toBe(true)
})

test("showing a view again in the app closes its undrawn pane before splitting a new one", async () => {
  const files = new Map<string, string>()
  const did: string[] = []
  let made = 0
  // Just what present reaches for in the app: files, the session, and herdr-app; no cockpit command, so no view is drawn.
  const fake = {
    env: { get: async (name: string) => (name === 'HOME' ? HOME : undefined) },
    session: { id: async () => 's1' },
    fs: {
      read: async (path: string) => {
        const content = files.get(path)
        if (content === undefined) throw new Error('ENOENT')
        return content
      },
      write: async (path: string, body: string) => void files.set(path, body),
      stat: async (path: string) => {
        if (!files.has(path)) throw new Error('ENOENT')
        return { size: 1 }
      },
    },
    process: {
      run: async (argv: string[]) => {
        const [command, args] = [argv[4], JSON.parse(argv[5] ?? '{}') as { pane?: string }]
        if (command === 'pane.split') return ran(0, JSON.stringify({ pane: `p${++made}` }))
        if (command === 'pane.close') {
          did.push(`close ${args.pane}`)
          return ran(1)
        }
        return ran(0, '{}')
      },
    },
  } as unknown as Parameters<typeof present>[0]
  const here = { pane: 'w1', tab: 'tb1', space: 'sp1', frontend: 'app', terminal: 't1', paneId: 'p0' } as Parameters<typeof present>[3]
  const spec = { title: 'Ask', at: Date.now(), session: 's1', blocks: [{ type: 'markdown', text: 'hi' }] }

  await present(fake, 'ultron-ask', spec, here)
  expect(did).toEqual([])
  await present(fake, 'ultron-ask', spec, here)
  expect(did).toEqual(['close p1'])
  expect(JSON.parse(files.get(`${DIR}/ultron-ask.app`)!)).toEqual({ pane: 'p2', terminal: 't1' })
})
