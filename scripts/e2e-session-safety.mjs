#!/usr/bin/env node
// Real compiled CLI against a scripted Messages API: a session must not write to
// the wrong checkout, lose a file or a finished reply, or stay stuck on one bad
// request.
// bun run compile && node scripts/e2e-session-safety.mjs [--entry dist/cli] [--artifacts <dir>] [--case <name>[,<name>]]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, crc32 } from 'node:zlib';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const artifactsPath = option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-session-safety-'));
mkdirSync(artifactsPath, { recursive: true });
const artifacts = realpathSync(artifactsPath);

const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
const say = text => [{ type: 'text', text }];
const rejected = (message, status = 400) => ({ status, message });
const blocksOf = body => (body.messages || []).flatMap(m => Array.isArray(m.content) ? m.content : [{ type: 'text', text: m.content }]);
const resultOf = (body, id) => {
  const block = blocksOf(body).find(b => b.type === 'tool_result' && b.tool_use_id === id);
  return block && (typeof block.content === 'string' ? block.content : JSON.stringify(block.content));
};
const imagesOf = body => (body.messages || []).flatMap((m, i) => (Array.isArray(m.content) ? m.content : []).flatMap((b, j) =>
  b.type === 'image' ? [{ path: `messages.${i}.content.${j}`, data: b.source.data }]
    : b.type === 'tool_result' && Array.isArray(b.content)
      ? b.content.flatMap((c, k) => c.type === 'image' ? [{ path: `messages.${i}.content.${j}.tool_result.content.${k}`, data: c.source.data }] : [])
      : []));
const promptOf = body => JSON.stringify(body.messages);
const git = (cwd, ...rest) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...rest], { cwd, encoding: 'utf8' });
const png = shade => {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const size = Buffer.alloc(4), sum = Buffer.alloc(4);
    size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(8, 0); header.writeUInt32BE(8, 4); header[8] = 8; header[9] = 0;
  const rows = Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([0, ...Array(8).fill(shade)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
};
const initRepo = ctx => {
  git(ctx.cwd, 'init', '-q', '-b', 'main');
  writeFileSync(join(ctx.cwd, 'tracked.txt'), 'TRACKED\n');
  git(ctx.cwd, 'add', '.'); git(ctx.cwd, 'commit', '-qm', 'fixture');
  // New worktrees start from the remote's default branch.
  git(ctx.dir, 'clone', '-q', '--bare', ctx.cwd, 'origin.git');
  git(ctx.cwd, 'remote', 'add', 'origin', join(ctx.dir, 'origin.git'));
  git(ctx.cwd, 'fetch', '-q'); git(ctx.cwd, 'remote', 'set-head', 'origin', 'main');
};
const readImages = (...names) => (body, ctx) => names.map((name, i) => tool(`img_${i}`, 'Read', { file_path: join(ctx.cwd, name) }));

// An agent whose first run changes nothing, then resumed twice; `isolation` picks the variant.
const resumeCase = (name, isolation, foreground = false) => ({
  name, tools: 'Agent,SendMessage,Bash',
  setup: initRepo,
  steps: isolation && !foreground
    ? [{ prompt: 'SAFETY_MAIN start' }, { prompt: 'SAFETY_MAIN restarted', args: ['--continue'] }]
    : [{ prompt: 'SAFETY_MAIN start' }],
  respond(body, ctx) {
    const all = promptOf(body);
    if (!all.includes('SAFETY_MAIN')) {
      const pass = all.includes('RESUME_3') ? 3 : all.includes('RESUME_2') ? 2 : all.includes('RESUME_1') ? 1 : 0;
      if (!pass) return say('CHILD_IDLE');
      const id = `child_bash_${pass}`;
      if (!resultOf(body, id)) return [tool(id, 'Bash', { command: pass === 1 ? 'pwd' : `pwd; echo x > made-${pass}.txt`, description: 'Show the folder' })];
      return say(`CHILD_DONE_${pass} ${resultOf(body, id)}`);
    }
    const id = all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)?.[1];
    if (!id) return [tool('spawn', 'Agent', { prompt: 'CHILD_START', description: 'Fixture child', subagent_type: 'general-purpose', run_in_background: !foreground, ...(isolation && { isolation: 'worktree' }) })];
    if (!all.includes('CHILD_IDLE')) return say('WAIT');
    for (const pass of ctx.step ? [1, 2, 3] : [1, 2]) {
      if (!resultOf(body, `resume_${pass}`)) return [tool(`resume_${pass}`, 'SendMessage', { to: id, message: `RESUME_${pass}`, summary: 'Resume the child' })];
      if (!all.includes(`CHILD_DONE_${pass}`)) return say('WAIT');
    }
    return say('MAIN_DONE');
  },
  check(ctx) {
    const seen = pass => ctx.requests.map(r => resultOf(r.body, `child_bash_${pass}`)).find(Boolean);
    const inTree = join(ctx.cwd, '.noa', 'worktrees');
    for (const pass of ctx.steps.length > 1 ? [1, 2, 3] : [1, 2]) {
      const pwd = seen(pass);
      assert.ok(pwd, `resume ${pass} never ran its command`);
      if (isolation) assert.ok(pwd.includes(inTree), `resume ${pass} ran outside a worktree: ${pwd}`);
      else assert.ok(!pwd.includes(inTree) && pwd.includes(ctx.cwd), `resume ${pass} left the checkout: ${pwd}`);
      if (pass > 1) assert.equal(existsSync(join(ctx.cwd, `made-${pass}.txt`)), !isolation, `resume ${pass} wrote to the wrong checkout`);
    }
  },
});

// A save that cannot complete. `sealed`: the folder refuses new files; `full`: no space left.
const saveCase = (name, { sealed, full }) => ({
  name, tools: 'Read,Write', platform: 'darwin',
  setup(ctx) {
    const image = join(ctx.dir, 'disk.dmg');
    ctx.volume = join(ctx.dir, 'volume');
    execFileSync('hdiutil', ['create', '-size', '4m', '-fs', 'HFS+', '-volname', 'noa-e2e', image], { stdio: 'ignore' });
    execFileSync('hdiutil', ['attach', image, '-nobrowse', '-mountpoint', ctx.volume], { stdio: 'ignore' });
    ctx.cleanup = () => execFileSync('hdiutil', ['detach', ctx.volume, '-force'], { stdio: 'ignore' });
    mkdirSync(join(ctx.volume, 'sub'));
    ctx.file = join(ctx.volume, 'sub', 'data.txt');
    writeFileSync(ctx.file, 'ORIGINAL\n'.repeat(50));
    symlinkSync(ctx.file, join(ctx.cwd, 'link.txt'));
    if (full) for (const size of [1 << 20, 1 << 16, 4096]) {
      try { for (let i = 0; ; i++) writeFileSync(join(ctx.volume, `fill-${size}-${i}`), Buffer.alloc(size, 1)); } catch {}
    }
    if (sealed) chmodSync(join(ctx.volume, 'sub'), 0o555);
  },
  steps: [{ prompt: 'Save the file.' }],
  respond(body, ctx) {
    const file_path = join(ctx.cwd, 'link.txt');
    if (!resultOf(body, 'read')) return [tool('read', 'Read', { file_path })];
    if (!resultOf(body, 'write')) return [tool('write', 'Write', { file_path, content: 'REPLACED\n'.repeat(60_000) })];
    return say('SAVE_DONE');
  },
  check(ctx) {
    const result = ctx.requests.map(r => resultOf(r.body, 'write')).find(Boolean);
    const now = readFileSync(ctx.file, 'utf8');
    if (full) {
      assert.ok(now === 'ORIGINAL\n'.repeat(50), `the old content was lost: ${now.length} bytes left`);
      assert.match(result, /ENOSPC|no space/i, `the failure was not reported: ${result}`);
    } else assert.equal(now, 'REPLACED\n'.repeat(60_000), `the save did not go through: ${result}`);
    assert.deepEqual(readdirSync(dirname(ctx.file)), ['data.txt'], 'a temporary file was left behind');
  },
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (read, what, limit = 20_000) => {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(100)) { const value = read(); if (value) return value; }
  throw new Error(`timeout: ${what}`);
};
const pids = pattern => { try { return execFileSync('pgrep', ['-f', pattern], { encoding: 'utf8' }).trim().split('\n').map(Number); } catch { return []; } };
const outputs = dir => readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.output'));

// A signal arrives after the reply is finished, while a background agent is still working.
const signalCase = (format, signal, code) => ({
  name: `signal-${signal.toLowerCase()}-${format}`, tools: 'Agent,Bash',
  steps: [{ prompt: 'SAFETY_MAIN start', format, async during(child, ctx) {
    await until(() => ctx.replied, 'the finished reply');
    await sleep(1500);
    child.kill(signal);
  } }],
  respond(body, ctx) {
    const all = promptOf(body);
    if (!all.includes('SAFETY_MAIN')) return [tool(`busy_${ctx.requests.length}`, 'Bash', { command: 'sleep 20', description: 'Stay busy' })];
    if (!resultOf(body, 'spawn')) return [tool('spawn', 'Agent', { prompt: 'CHILD_START', description: 'Fixture child', subagent_type: 'general-purpose', run_in_background: true })];
    ctx.replied = true;
    return say('FINISHED_REPLY');
  },
  check(ctx) {
    const { stdout, exitCode } = ctx.results[0];
    assert.equal(exitCode, code);
    if (format === 'text') assert.equal(stdout, 'FINISHED_REPLY\n');
    else {
      const results = stdout.trim().split('\n').map(line => JSON.parse(line)).filter(e => e.type === 'result');
      assert.deepEqual(results.map(r => r.result), ['FINISHED_REPLY']);
    }
  },
});

const orphanCase = (name, sandbox) => {
  const seconds = `${sandbox ? 41 : 43}.${process.pid}`, kept = `${sandbox ? 45 : 47}.${process.pid}`;
  return { name, tools: 'Bash', platform: 'darwin', sources: 'user',
    settings: { sandbox: { enabled: sandbox, autoAllowBashIfSandboxed: true } },
    steps: [{ prompt: 'Run it.', async during(child, ctx) {
      await until(() => {
        if (ctx.ended !== undefined) throw new Error(`the command ended before it could be killed: ${ctx.ended}`);
        return pids(`sleep ${seconds}`).length;
      }, 'the command to start');
      ctx.before = pids(`sleep ${kept}`);
      child.kill('SIGKILL');
      await sleep(2000);
      ctx.left = pids(`sleep ${seconds}`); ctx.kept = pids(`sleep ${kept}`);
      for (const pid of [...ctx.left, ...ctx.kept]) try { process.kill(pid, 'SIGKILL'); } catch {}
    } }],
    respond(body, ctx) {
      ctx.ended = resultOf(body, 'hang');
      if (ctx.ended !== undefined) return say('DONE');
      return !resultOf(body, 'detach') ? [tool('detach', 'Bash', { command: `python3 -c "import subprocess as s; s.Popen(['sleep','${kept}'],start_new_session=True,stdin=s.DEVNULL,stdout=s.DEVNULL,stderr=s.DEVNULL)"`, description: 'Leave a server running' })]
        : [tool('hang', 'Bash', { command: `echo go; sleep ${seconds}; echo end`, description: 'Wait' })];
    },
    check(ctx) {
      writeFileSync(join(ctx.dir, 'pids.json'), JSON.stringify({ before: ctx.before, kept: ctx.kept, left: ctx.left }));
      assert.deepEqual(ctx.left, [], 'the command outlived the session');
      assert.equal(ctx.before.length, 1, 'fixture: nothing was detached');
      assert.deepEqual(ctx.kept, ctx.before, 'a process the user detached on purpose was killed');
    } };
};
const backgroundCase = (name, args, kept) => ({ name, tools: 'Bash',
  steps: [{ prompt: 'Run it.', args }],
  async respond(body) {
    if (!resultOf(body, 'bg')) return [tool('bg', 'Bash', { command: 'echo PRIVATE_OUTPUT; sleep 1', description: 'Background work', run_in_background: true })];
    await sleep(500);
    return say('DONE');
  },
  check(ctx) { assert.equal(outputs(ctx.tmp).length > 0, kept, `output files left: ${outputs(ctx.tmp)}`); } });

// Output too long to show whole is also saved where the model can read it.
const largeOutputCase = (name, args, kept) => ({ name, tools: 'Bash',
  steps: [{ prompt: 'Run it.', args }],
  respond: body => resultOf(body, 'big') ? say('DONE') : [tool('big', 'Bash', { command: 'seq 1 60000', description: 'Print a lot' })],
  check(ctx) {
    const path = resultOf(ctx.requests.at(-1).body, 'big').match(/saved to: (\S+)/)?.[1];
    assert.ok(path, 'the model was not told where the output is');
    assert.equal(existsSync(path), kept, `${path} ${kept ? 'is gone' : 'was left'}`);
    if (!kept) assert.ok(!existsSync(dirname(path)), 'an empty folder was left');
  } });

const imageSetup = ctx => { writeFileSync(join(ctx.cwd, 'good.png'), png(40)); writeFileSync(join(ctx.cwd, 'bad.png'), png(200)); };
const answered = (body, images) => images.some((_, i) => !resultOf(body, `img_${i}`));
const cases = [
  resumeCase('worktree-resume', true),
  resumeCase('worktree-resume-foreground', true, true),
  resumeCase('plain-resume', false),
  saveCase('save-disk-full', { full: true }),
  saveCase('save-sealed-folder', { sealed: true }),
  saveCase('save-sealed-folder-disk-full', { sealed: true, full: true }),
  { name: 'import-links', tools: 'Read', sources: 'user,project',
    setup(ctx) {
      const outside = join(ctx.dir, 'outside');
      for (const path of [outside, join(ctx.cwd, 'real')]) mkdirSync(path);
      writeFileSync(join(outside, 'a.md'), 'EXTERNAL_PLAIN');
      writeFileSync(join(outside, 'b.md'), 'EXTERNAL_VIA_FOLDER');
      writeFileSync(join(outside, 'c.md'), 'EXTERNAL_VIA_FILE');
      writeFileSync(join(outside, 'd.md'), 'EXTERNAL_NESTED');
      writeFileSync(join(ctx.cwd, 'real', 'in.md'), 'INTERNAL_LINKED');
      writeFileSync(join(ctx.cwd, 'nested.md'), 'INTERNAL_NESTED\n@lnk/d.md\n');
      symlinkSync(outside, join(ctx.cwd, 'lnk'));
      symlinkSync(join(outside, 'c.md'), join(ctx.cwd, 'file.md'));
      symlinkSync(join(ctx.cwd, 'real'), join(ctx.cwd, 'inner'));
      writeFileSync(join(ctx.cwd, 'CLAUDE.md'), 'PROJECT_ROOT\n@../outside/a.md\n@lnk/b.md\n@file.md\n@inner/in.md\n@nested.md\n');
      // The project itself is opened through a link.
      ctx.alias = join(ctx.dir, 'alias'); symlinkSync(ctx.cwd, ctx.alias);
    },
    steps: [{ prompt: 'Hello.' }, { prompt: 'Hello.', alias: true }],
    respond: () => say('IMPORTS_DONE'),
    check(ctx) {
      for (const step of [0, 1]) {
        const sent = JSON.stringify(ctx.requests.filter(r => r.step === step).map(r => r.body));
        for (const text of ['PROJECT_ROOT', 'INTERNAL_LINKED', 'INTERNAL_NESTED']) assert.ok(sent.includes(text), `${text} did not load`);
        assert.deepEqual(sent.match(/EXTERNAL_[A-Z_]+/g) ?? [], [], 'an unapproved external import was sent');
      }
    } },
  { name: 'images-unsupported', tools: 'Read', setup: imageSetup,
    steps: [{ prompt: 'Look at it.' }, { prompt: 'Plain text turn.', args: ['--continue'] }, { prompt: 'Look again.', args: ['--continue'], model: 'claude-sonnet-4-6' }],
    respond(body, ctx) {
      if (!body.model.includes('sonnet') && imagesOf(body).length) return rejected('This model does not support image input.');
      return answered(body, [1]) ? readImages('good.png')(body, ctx) : say('LOOKED');
    },
    check(ctx) {
      assert.deepEqual(ctx.requests.map(r => [r.step, r.status, imagesOf(r.body).length]), [[0, 200, 0], [0, 400, 1], [0, 200, 0], [1, 200, 0], [2, 200, 1]]);
      assert.match(promptOf(ctx.requests[2].body), /Image left out/, 'the model was not told');
      assert.match(ctx.results[0].stderr, /does not accept images/, 'the user was not told');
      assert.deepEqual(ctx.results.map(r => [r.exitCode, r.result]), Array(3).fill([0, 'LOOKED']));
    } },
  ...[['image-damaged', 'Could not process image', true], ['image-damaged-unnamed', 'Could not process image'], ['image-refused-alone', 'This image is not supported']].map(([name, message, named]) => ({ name, tools: 'Read', setup: imageSetup,
    steps: [{ prompt: 'Look at them.' }, { prompt: 'Plain text turn.', args: ['--continue'] }],
    respond(body, ctx) {
      const bad = imagesOf(body).find(i => i.data === png(200).toString('base64'));
      if (bad) return rejected(named ? `${bad.path}.image.source.base64.data: ${message}` : message);
      if (!resultOf(body, 'img_0')) return readImages('good.png')(body, ctx);
      return resultOf(body, 'img_1') ? say('LOOKED') : [tool('img_1', 'Read', { file_path: join(ctx.cwd, 'bad.png') })];
    },
    check(ctx) {
      assert.deepEqual(ctx.requests.map(r => [r.step, r.status, imagesOf(r.body).length]), [[0, 200, 0], [0, 200, 1], [0, 400, 2], [0, 200, 1], [1, 200, 1]]);
      assert.deepEqual(ctx.results.map(r => [r.exitCode, r.result]), Array(2).fill([0, 'LOOKED']));
    } })),
  ...[['image-unrelated-error', 'This model does not support image generation with tools.', 1], ['images-always-rejected', 'This model does not support images.', 2]].map(([name, message, expected]) => (
    { name, tools: 'Read', setup: imageSetup, steps: [{ prompt: 'Look at it.', fails: true }],
      respond: (body, ctx) => answered(body, [1]) ? readImages('good.png')(body, ctx) : rejected(message),
      check(ctx) {
        assert.equal(ctx.requests.filter(r => r.status === 400).length, expected, 'wrong number of attempts');
        assert.notEqual(ctx.results[0].exitCode, 0);
        assert.ok(ctx.results[0].stdout.includes(message), 'the error was hidden');
      } })),
  ...[['text', 'SIGTERM', 143], ['json', 'SIGTERM', 143], ['stream-json', 'SIGTERM', 143], ['text', 'SIGINT', 0], ['json', 'SIGINT', 0]].map(c => signalCase(...c)),
  orphanCase('killed-sandboxed', true), orphanCase('killed-unsandboxed', false),
  backgroundCase('background-output-private', ['--no-session-persistence'], false), backgroundCase('background-output-kept', [], true),
  largeOutputCase('large-output-private', ['--no-session-persistence'], false), largeOutputCase('large-output-kept', [], true),
  { name: 'nul-bytes', tools: 'Bash,Read,Grep', sources: 'user',
    settings: { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: `printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"hook\\\\u0000text"}}'` }] }] } },
    setup(ctx) { writeFileSync(join(ctx.cwd, 'nul.txt'), 'left\0right\n'); },
    steps: [{ prompt: 'Read them.' }, { prompt: 'Again.', args: ['--continue'] }],
    respond: body => ['bash', 'read', 'grep', 'fail'].every(id => resultOf(body, id)) ? say('DONE') : [
      tool('bash', 'Bash', { command: "printf 'left\\0right'", description: 'Print a NUL' }), tool('read', 'Read', { file_path: 'nul.txt' }),
      tool('grep', 'Grep', { pattern: 'left', output_mode: 'content' }), tool('fail', 'Bash', { command: "printf 'bad\\0news'; exit 3", description: 'Fail with a NUL' })],
    check(ctx) {
      assert.ok(ctx.requests.length >= 3);
      for (const { raw, step } of ctx.requests) assert.ok(!raw.includes('\\u0000'), `step ${step} sent a NUL: ${raw.match(/.{60}\\u0000.{20}/)?.[0]}`);
      assert.match(resultOf(ctx.requests[1].body, 'bash'), /left\uFFFDright/);
    } },
  ...['', '; exit 4'].map(end => ({ name: end ? 'lost-output-failed' : 'lost-output', tools: 'Bash',
    setup(ctx) {
      // A short folder, since the project folder is named differently for a long one.
      ctx.cwd = join(ctx.tmp, 'work'); mkdirSync(ctx.cwd);
      // A plain file where the full outputs would be saved.
      const session = join(ctx.config, 'projects', ctx.cwd.replace(/[^a-zA-Z0-9]/g, '-'), '11111111-2222-4333-8444-555555555555');
      mkdirSync(session, { recursive: true }); writeFileSync(join(session, 'tool-results'), '');
    },
    steps: [{ prompt: 'Run it.', args: ['--session-id', '11111111-2222-4333-8444-555555555555'] }],
    respond: body => resultOf(body, 'big') ? say('DONE') : [tool('big', 'Bash', { command: `seq 1 60000${end}`, description: 'Print a lot' })],
    check(ctx) {
      const result = resultOf(ctx.requests.at(-1).body, 'big');
      assert.ok(!result.includes('60000'), 'fixture output was not cut');
      assert.match(result, /output above is incomplete/, 'the cut was not mentioned');
    } })),
  { name: 'classifier-stop-reason', tools: 'Bash', mode: 'auto', noAllow: true,
    steps: [{ prompt: 'Run it.', model: 'claude-sonnet-5' }],
    side: body => JSON.stringify(body).includes('<severity>') ? { text: '<severity>3</severity>', stop: 'END_TURN' } : undefined,
    respond: body => resultOf(body, 'run') ? say('DONE') : [tool('run', 'Bash', { command: 'python3 -c "print(6*7)"', description: 'Compute' })],
    check(ctx) {
      assert.ok(ctx.sides > 0, 'the classifier was never asked');
      assert.equal(resultOf(ctx.requests.at(-1).body, 'run'), '42');
    } },
  { name: 'images-unsupported-openai', tools: 'Read', setup: imageSetup, openai: true,
    steps: [{ prompt: 'Look at @good.png please.' }, { prompt: 'Plain text turn.', args: ['--continue'] }],
    respond: body => JSON.stringify(body.messages).includes('"image_url"') ? rejected('Image input not supported for this model') : say('LOOKED'),
    check(ctx) {
      assert.deepEqual(ctx.requests.map(r => [r.step, r.status]), [[0, 400], [0, 200], [1, 200]]);
      assert.match(promptOf(ctx.requests[1].body), /Image left out/);
      assert.deepEqual(ctx.results.map(r => r.result), ['LOOKED', 'LOOKED']);
      const notice = ctx.results[0].stdout.split('\n').find(line => line.includes('"rejected_images"'));
      assert.ok(notice?.includes('does not accept images'), 'stream-json clients were not told');
    } },
].filter(c => !option('--case') || option('--case').split(',').includes(c.name));
assert.ok(cases.length, 'unknown --case');

let active;
const server = createServer(async (req, res) => {
  const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const openai = req.url.includes('/chat/completions');
    if (!(openai || req.url.includes('/messages')) || req.url.includes('count_tokens')) return json(200, { input_tokens: 100 });
    const body = JSON.parse(raw);
    const main = body.tools?.length > 0;
    const side = main ? undefined : active.side?.(body);
    if (side) active.sides = (active.sides ?? 0) + 1;
    const answer = main ? await active.respond(body, active) : say(side?.text ?? 'SIDE_DONE');
    if (main) active.requests.push({ step: active.step, status: answer.status ?? 200, body, raw });
    if (answer.status) return json(answer.status, { type: 'error', error: { type: 'invalid_request_error', message: answer.message } });
    if (openai) {
      const choice = part => ({ id: 'chat', object: body.stream ? 'chat.completion.chunk' : 'chat.completion', model: body.model, choices: [{ index: 0, finish_reason: 'stop', ...part }], usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 } });
      const reply = { role: 'assistant', content: answer[0].text };
      if (!body.stream) return json(200, choice({ message: reply }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return res.end(`data: ${JSON.stringify(choice({ delta: reply }))}\n\ndata: [DONE]\n\n`);
    }
    const stop_reason = side?.stop ?? (answer.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
    const message = { id: `msg_${Math.random().toString(36).slice(2)}`, type: 'message', role: 'assistant', model: body.model,
      content: answer, stop_reason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 10 } };
    if (!body.stream) return json(200, message);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    emit('message_start', { message: { ...message, content: [], stop_reason: null } });
    answer.forEach((block, index) => {
      emit('content_block_start', { index, content_block: block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' } });
      emit('content_block_delta', { index, delta: block.type === 'tool_use'
        ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
      emit('content_block_stop', { index });
    });
    emit('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } });
    emit('message_stop', {});
    res.end();
  } catch (error) { active.serverError ??= String(error.stack || error); json(500, {}); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));

async function run(scenario) {
  const dir = join(artifacts, scenario.name);
  const ctx = active = { ...scenario, dir, cwd: join(dir, 'work'), requests: [], results: [] };
  const config = join(dir, 'config'), home = join(dir, 'home');
  // Short whatever the artifact path is: sandbox sockets live here, and macOS caps their path length.
  ctx.tmp = mkdtempSync(join(realpathSync('/tmp'), 'nss-')); ctx.config = config;
  for (const path of [ctx.cwd, config, home]) mkdirSync(path, { recursive: true });
  writeFileSync(join(config, 'settings.json'), JSON.stringify(scenario.settings ?? {}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL'].includes(k)));
  Object.assign(env, { HOME: home, TMPDIR: ctx.tmp, CLAUDE_CODE_TMPDIR: ctx.tmp, CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_PRODUCT_DIR: config, ANTHROPIC_API_KEY: 'isolated-dummy',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, DISABLE_AUTOUPDATER: '1',
    ...(scenario.openai && { CLAUDE_CODE_USE_OPENAI: '1', OPENAI_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, OPENAI_API_KEY: 'isolated-dummy' }) });
  try {
    await scenario.setup?.(ctx);
    for (const [index, step] of scenario.steps.entries()) {
      ctx.step = index;
      const format = step.format ?? 'stream-json';
      const command = ['--print', ...(step.args ?? []), '--output-format', format, ...(format === 'stream-json' ? ['--verbose'] : []),
        '--model', step.model ?? 'claude-haiku-5-5', '--strict-mcp-config', '--setting-sources', scenario.sources ?? '', '--permission-mode', scenario.mode ?? 'dontAsk',
        '--tools', scenario.tools, ...(scenario.noAllow ? [] : ['--allowedTools', scenario.tools]), '--max-turns', '20', '--', step.prompt];
      const child = spawn(entry, command, { cwd: step.alias ? ctx.alias : ctx.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 60_000);
      const closed = new Promise(r => child.on('close', (code, signal) => r(code ?? signal)));
      try { await step.during?.(child, ctx); } catch (error) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        await closed;
        clearTimeout(timer);
        throw error;
      }
      const exitCode = await closed;
      clearTimeout(timer);
      const events = stdout.trim().split('\n').flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
      ctx.results.push({ exitCode, stdout, stderr, result: events.findLast(e => e.type === 'result')?.result });
      writeFileSync(join(dir, `step-${index}.stdout`), stdout);
      writeFileSync(join(dir, `step-${index}.stderr`), stderr);
      if (!step.fails && !step.during) assert.equal(exitCode, 0, `step ${index}: exit ${exitCode}\n${stderr}${stdout.slice(-600)}`);
    }
    assert.equal(ctx.serverError, undefined, ctx.serverError);
    await scenario.check(ctx);
  } finally {
    writeFileSync(join(dir, 'requests.json'), JSON.stringify(ctx.requests.map(({ raw, ...r }) => r), null, 1));
    ctx.cleanup?.();
    rmSync(ctx.tmp, { recursive: true, force: true });
  }
}

const outcomes = [];
try {
  for (const scenario of cases) {
    if (scenario.platform && scenario.platform !== process.platform) { console.log(`SKIP ${scenario.name}: ${scenario.platform} only`); continue; }
    try { await run(scenario); outcomes.push({ name: scenario.name, pass: true }); console.log(`PASS ${scenario.name}`); }
    catch (error) { outcomes.push({ name: scenario.name, pass: false, error: String(error.message || error) }); console.log(`FAIL ${scenario.name}: ${String(error.message || error).slice(0, 500)}`); }
  }
} finally {
  server.close(); server.closeAllConnections();
  let revision = 'unavailable';
  try { revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(); } catch {}
  writeFileSync(join(artifacts, 'manifest.json'), JSON.stringify({ command: ['node', 'scripts/e2e-session-safety.mjs', ...args].join(' '), revision, entry,
    entrySha256: createHash('sha256').update(readFileSync(entry)).digest('hex'), outcomes }, null, 2));
  console.log(`artifacts: ${artifacts}`);
}
process.exitCode = outcomes.every(o => o.pass) ? 0 : 1;
