#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Exercises the compiled CLI and actual tools; only the model transport is scripted.
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const entry = resolve(option('--entry') || join(repo, 'dist/cli'));
const compare = option('--compare');
const artifacts = resolve(option('--artifacts') || mkdtempSync(join(tmpdir(), 'noa-loop-e2e-')));
mkdirSync(artifacts, { recursive: true });
const model = 'claude-sonnet-4-6';
// A 200k-window model, so a gateway naming a 1M model in its responses offers a "larger window".
const modelFor = scenario => option('--model') || (scenario === 'gateway-model-name' ? 'claude-haiku-4-5' : scenario === 'schema-failed' || scenario === 'schema-failed-twice' ? 'claude-opus-5-6' : scenario === 'preserved-thinking' ? 'claude-opus-5-6' : scenario === 'mode-bypass-opus55' ? 'claude-opus-5-5' : scenario === 'mode-bypass-opus56' ? 'claude-opus-5-6' : scenario === 'opus-1m-cache-off' ? 'claude-opus-4-6[1m]' : scenario === 'mandatory-thinking' ? 'kimi/k3.1-pro' : (scenario === 'agent-effort-plan' || scenario === 'plan-compact-overflow') ? 'opusplan' : scenario.startsWith('openai-responses') ? 'gpt-6.1-sol' : model);
const sentinel = 'KEEP_IDENTIFIER=loop-sentinel-42';
const apiFailures = {
  'provider-exhausted': { status: 429, type: 'exceeded_current_quota_error', match: /429/ },
  'provider-transient-limit': { status: 429, type: 'rate_limit_error', message: 'Temporary rate limit', requests: 2, match: /429/ },
  'openai-exhausted': { status: 429, code: 'insufficient_quota', match: /429/ },
  'openai-stream-quota': { status: 200, code: 'insufficient_quota', match: /Fixture rejection/ },
  'openai-empty-choices-quota': { status: 200, choices: [], code: 'insufficient_quota', match: /Fixture rejection/ },
  'openai-stream-credits': { status: 200, details: { error_code: 'credits_required' }, match: /Fixture rejection/ },
  'provider-stream-credits': { status: 200, details: { error_code: 'credits_required' }, match: /Fixture rejection/ },
  'provider-credit-fetch': { status: 429, details: { error_code: 'credits_required' }, headers: { 'anthropic-ratelimit-unified-overage-disabled-reason': 'fetch_error' }, requests: 2, match: /429/ },
  'openai-overload-veto': { status: 429, type: 'overloaded_error', headers: { 'x-should-retry': 'false' }, match: /429/ },
  'openai-invalid-token': { status: 403, code: 'invalid_token', message: 'Not valid', match: /failed to authenticate/i },
  'gateway-auth-html': { status: 401, html: true, requests: 2, match: /401/ },
  'openai-responses-quota': { status: 200, code: 'subscription_sharing_usage_limit_exceeded', match: /subscription_sharing_usage_limit_exceeded/ },
  'openai-credits': { status: 429, details: { error_code: 'credits_required', private: 'PRIVATE_DETAIL' }, match: /429/ },
  'provider-disabled': { status: 429, headers: { 'anthropic-ratelimit-unified-overage-disabled-reason': 'org_level_disabled_until' }, match: /429/ },
  'overload-no-retry': { status: 529, type: 'overloaded_error', headers: { 'x-should-retry': 'false' }, match: /529.*gateway/i },
  'gateway-html': { status: 200, html: true, requests: 2, match: /malformed.*200.*gateway/i },
  'openai-forbidden': { status: 403, type: 'permission_error', match: /access denied/i },
  'openai-auth-denied': { status: 403, type: 'authentication_error', match: /failed to authenticate/i },
  'provider-revoked': { status: 403, message: 'OAuth token has been revoked', requests: 2, match: /OAuth token revoked/i },
  'openai-body-limit': { status: 413, message: 'Request body too large', match: /request body too large/i },
};
const excluded = new Set((option('--exclude') || '').split(',').filter(Boolean));
const cases = ['agent-nested', 'agent-budget', 'agent-budget-resume', 'agent-stop-pending', 'agent-owned-results', 'agent-owned-auto', 'auto-plan-race', 'auto-stage2-error', 'agent-cascade-stop', 'agent-schema', 'agent-schema-bg', 'agent-stop-cap', 'agent-stop-cap-bg', 'hook-output', 'hook-output-null', 'blocking-limit', 'image-error', 'small-window-overflow', 'read', 'read-repeat', 'large-output', 'max-turns', 'malformed', 'empty', 'alternating', 'fallback', 'provider-quota', ...Object.keys(apiFailures), 'refusal', 'refusal-thinking', 'refusal-tool', 'refusal-repeat', 'truncated', 'tool-input-streaming', 'tool-input-nonstream', 'stale-signature', 'budget-streaming', 'budget-nonstream', 'permission-deny', 'deny-rule', 'mode-auto', 'mode-bypass', 'mode-bypass-off', 'mode-bypass-opus55', 'mode-bypass-opus56', 'hook-block', 'hook-stop-cap', 'compact-resume', 'task-crud', 'task-metadata-race', 'task-dependency-race', 'goal-child-usage', 'agent-custom-fork', 'agent-bypass-blocked', 'agent-bypass-auto', 'agent-effort', 'agent-effort-plan', 'hook-composition', 'tombstone-resume', 'concurrency-streaming', 'concurrency-nonstream', 'background-deadline', 'monitor', 'monitor-timeout', 'monitor-persistent', 'monitor-after-turn', 'cron', 'cron-disabled', 'cron-durable', 'cron-wakeup', 'cron-resume', 'cron-resume-compact', 'cron-resume-missed', 'cron-resume-fork', 'cron-resume-handover', 'cron-wrapper', 'openai-overflow', 'openai-usage', 'openai-usage-nonstream', 'openai-tools', 'openai-tool-image', 'openai-tool-image-text-only', 'openai-max-tokens-cap', 'openai-max-tokens-vllm', 'openai-responses', 'openai-responses-effort', 'bedrock-overflow', 'bedrock-bare-overflow', 'bedrock-media-overflow', 'request-body-overflow', 'request-body-with-media-overflow', 'compact-summary-cutoff-overflow', 'compact-summary-resume-overflow', 'plan-compact-overflow', 'pdf-batch-reject', 'opus-1m-cache-off', 'field-reject', 'extra-body-sampling', 'schema-failed', 'schema-failed-twice', 'gateway-model-name', 'preserved-thinking', 'mandatory-thinking'].filter(name => !excluded.has(name)).filter(name => !option('--case') || name === option('--case')).filter((_, i) => {
  // --shard K/N runs every Nth case starting at K, so CI can split the suite across runners.
  const shard = option('--shard')?.match(/^(\d+)\/(\d+)$/);
  return !shard || i % Number(shard[2]) === Number(shard[1]) - 1;
});
assert.ok(cases.length > 0, 'unknown --case or empty --shard');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const textOf = content => typeof content === 'string' ? content : (content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
const delay = ms => new Promise(r => setTimeout(r, ms));
let active;

const server = createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    const openai = req.url.includes('/chat/completions');
    const responses = req.url.endsWith('/responses');
    if (!openai && !responses && !req.url.includes('/messages')) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return;
    }
    if (req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"input_tokens":100}');
      return;
    }
    // The 2026-10-21 Messages API rejects sampling params even at default values.
    if (!openai && !responses && ['temperature', 'top_p', 'top_k'].some(k => k in body)) {
      error(400, 'invalid_request_error', 'sampling parameter: Extra inputs are not permitted');
      return;
    }
    // A small model behind an OpenAI-compatible endpoint: output capped at 8192
    // (OpenAI's wording), or a 32768 window holding 20000 prompt tokens (vLLM's).
    if (openai && active.case.startsWith('openai-max-tokens')) {
      const mt = body.max_tokens;
      const message = active.case === 'openai-max-tokens-vllm'
        ? mt + 20000 > 32768 && `This model's maximum context length is 32768 tokens. However, you requested ${mt + 20000} tokens (20000 in the messages, ${mt} in the completion). Please reduce the length of the messages or completion.`
        : mt > 8192 && `max_tokens is too large: ${mt}. This model supports at most 8192 completion tokens, whereas you provided ${mt}.`;
      if (message) {
        active.rejected.push(mt);
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } }));
        return;
      }
    }
    const lastText = textOf(body.messages?.at(-1)?.content);
    const summary = lastText.startsWith('CRITICAL: Respond with TEXT ONLY.') || /create a detailed continuation summary|summarize the recent messages|summary of the conversation|summarizing.*conversation/i.test(lastText) || (active.case.startsWith('compact-summary-') && lastText.startsWith('Output token limit hit'));
    active.requests.push({ path: req.url, body, summary, auth: req.headers.authorization, sessionHeader: req.headers['session-id'] });
    writeFileSync(join(active.dir, 'requests.json'), JSON.stringify(active.requests, null, 2));
    const harness = active.case.startsWith('task-') || active.case === 'goal-child-usage' || active.case==='agent-custom-fork' || active.case.startsWith('agent-bypass-') || active.case.startsWith('agent-effort') || active.case==='agent-nested' || active.case.startsWith('agent-owned-') || active.case==='agent-cascade-stop' || active.case==='agent-stop-pending' || active.case.startsWith('agent-budget') || /^agent-(schema|stop-cap)/.test(active.case);
    const bypassAgentChild=active.case.startsWith('agent-bypass-')&&JSON.stringify(body.system||'').includes('BYPASS_CHILD_RULE');
    const customChild=active.case==='agent-custom-fork'&&((lastText.includes('CHILD_CUSTOM_FORK_')||body.tools?.every(t=>t.name==='Read'))||body.messages?.at(-1)?.content?.some?.(b=>b.type==='tool_result'&&b.tool_use_id.startsWith('custom_read_')));
    const effortChild=active.case.startsWith('agent-effort')&&JSON.stringify(body.system||'').includes('EFFORT_PROBE_RULE');
    const child = customChild || bypassAgentChild || effortChild || active.case === 'goal-child-usage' && (lastText.includes('CHILD_USAGE_FIXTURE') || body.messages?.at(-1)?.content?.some?.(b => b.type === 'tool_result' && b.tool_use_id === 'child_read'));
    active.requests.at(-1).child = child;
    const n = active.requests.filter(r => active.case !== 'openai-usage-nonstream' || !r.body.stream).filter(r => (harness || active.case.startsWith('hook-') || active.case.startsWith('concurrency-') || active.case === 'background-deadline' || active.case.startsWith('monitor')) ? r.body.tools?.length && !r.child : !r.summary).length;
    function error(status, type, message) {
      res.writeHead(status, { 'content-type': 'application/json', 'retry-after': '0', 'x-should-retry': status === 529 ? 'true' : 'false' });
      res.end(JSON.stringify({ type: 'error', error: { type, message } }));
    }
    const failure = apiFailures[active.case];
    if (failure) {
      const { status, type = 'api_error', message = 'Fixture rejection', code, details, headers } = failure;
      const payload = JSON.stringify({ type: 'error', error: { type, code, message, details }, choices: failure.choices });
      if (failure.html) {
        res.writeHead(status, { 'content-type': 'text/html' });
        res.end('<html>PRIVATE_DETAIL</html>');
      } else if (status === 200) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`event: error\ndata: ${payload}\n\n`);
      } else {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(payload);
      }
      return;
    }
    if (active.case === 'pdf-batch-reject' && active.phase !== 'reattach') {
      for (const [mi, m] of body.messages.entries()) {
        if (!Array.isArray(m.content)) continue;
        const ci = m.content.findIndex(b => b.type === 'document' && b.source.data === active.rejectedPdf);
        if (ci >= 0) return error(400, 'invalid_request_error', active.phase === 'ambiguous'
          ? 'The PDF specified was not valid'
          : `messages.${mi}.content.${ci}: The PDF specified was not valid`);
      }
    }
    if (active.case === 'mandatory-thinking' && (!body.thinking || body.thinking.type === 'disabled')) {
      error(400, 'invalid_request_error', 'K3.1 Pro does not support disabled thinking mode. Please enable thinking and try again');
      return;
    }
    if (active.case === 'auto-stage2-error' && JSON.stringify(body.system || '').includes('<block>')) {
      // Stage 1 blocks every command, so stage 2 runs and fails with a transient 500.
      if (JSON.stringify(body).includes('Review the classification process')) return error(500, 'api_error', 'Overloaded (scripted)');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'msg_cls', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: '<block>yes</block>' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    if ((active.case === 'agent-owned-auto' || active.case === 'auto-plan-race') && JSON.stringify(body.system || '').includes('<block>')) {
      // Auto-mode classifier. The grandchild's hand-back review is slow, which
      // holds its notification back after its task is already completed.
      if (JSON.stringify(body.messages).includes('GRANDCHILD_RESULT_42')) await delay(1500);
      if (active.case === 'auto-plan-race') {
        active.onClassifier?.();
        await delay(500);
      }
      const msg = { id: 'msg_cls', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: '<block>no</block>' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(msg)); return; }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (t, d) => res.write(`event: ${t}\ndata: ${JSON.stringify({ type: t, ...d })}\n\n`);
      ev('message_start', { message: { ...msg, content: [], stop_reason: null } });
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: '<block>no</block>' } });
      ev('content_block_stop', { index: 0 });
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } });
      ev('message_stop', {}); res.end(); return;
    }
    if (active.case === 'tool-input-nonstream' && body.stream) {
      // Fail before any output so the real Anthropic transport takes its JSON fallback.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Scripted non-streaming fallback' } })}\n\n`);
      return;
    }
    if (active.case === 'compact-resume' && summary && raw.length > 500_000) {
      error(400, 'invalid_request_error', 'prompt is too long: 280000 tokens > 200000 maximum');
      return;
    }
    if (active.case === 'image-error') {
      error(400, 'invalid_request_error', 'image exceeds 5 MB maximum: 5316852 bytes > 5242880 bytes'); return;
    }
    if (active.case === 'small-window-overflow' && !summary) {
      active.endpointLimit ??= Math.ceil(JSON.stringify({system:body.system,tools:body.tools}).length/4)+2000;
      const tokens=Math.ceil(JSON.stringify({system:body.system,tools:body.tools,messages:body.messages}).length/4);
      if (tokens>active.endpointLimit) {error(400,'invalid_request_error',`prompt is too long: ${tokens} tokens > ${active.endpointLimit} maximum`);return;}
    }
    if (active.case === 'field-reject') {
      if (body.metadata) { error(400, 'invalid_request_error', 'metadata: Extra inputs are not permitted'); return; }
    }
    if (active.case === 'fallback' && n <= 8) {
      error(529, 'overloaded_error', 'Scripted overload on primary and fallback');
      return;
    }
    // After one real tool round (history to compact), a gateway-style
    // overflow: plain text, not JSON, so only the status
    // classification can carry the context-overflow signal.
    if (active.case === 'openai-overflow' && !summary && n === 2) {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end("This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.");
      return;
    }
    // Bedrock's overflow wording, served over the Anthropic transport: this
    // checks the wording → reactive compact path, not Bedrock's own client.
    if (active.case === 'bedrock-overflow' && !summary && n === 2) {
      error(400, 'invalid_request_error', 'Input is too long for requested model.');
      return;
    }
    // Bedrock's bare wording: a token overflow without images in the request,
    // a byte overflow (strip the media) with one.
    if ((active.case === 'bedrock-bare-overflow' || active.case === 'bedrock-media-overflow') && !summary && n === 2) {
      error(400, 'invalid_request_error', 'Input is too long.');
      return;
    }
    if (!summary && ((['request-body-overflow', 'compact-summary-cutoff-overflow', 'compact-summary-resume-overflow'].includes(active.case) && n === 2) || (active.case === 'request-body-with-media-overflow' && n === 3))) {
      error(413, 'request_too_large', 'Request body too large');
      return;
    }
    if(active.case==='provider-quota'){error(403,'permission_error',"You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends.");return;}
    // n also counts classifier calls; this counts only main-agent turns.
    const mainTurn = active.requests.filter(r => r.body.tools?.length).length;
    let content, stop = 'end_turn';
    if (harness && !body.tools?.length) {
      content = [{type:'text',text:active.case==='goal-child-usage'?JSON.stringify({achieved:true,reason:'Fixture child Read completed.'}):'metadata'}];
    } else if (customChild) {
      active.childRequests=(active.childRequests||0)+1;
      active.requests.at(-1).childStep=active.childRequests;
      const reading=active.childRequests%2===1;
      content=reading?[{type:'tool_use',id:'custom_read_'+active.childRequests,name:'Read',input:{file_path:join(active.dir,'fixture.txt')}}]:[{type:'text',text:'CUSTOM_DONE'}];stop=reading?'tool_use':'end_turn';
    } else if (effortChild) {
      content=[{type:'text',text:'EFFORT_CHILD_DONE'}];
    } else if(active.case.startsWith('agent-effort')) {
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const type=active.case==='agent-effort-plan'?(n===1?'inheritprobe':undefined):n===1?'otherprobe':n===2?'sameprobe':undefined;
      content=type?[{type:'tool_use',id:'effort_'+n,name:agentName,input:{prompt:'Effort fixture',description:'Effort fixture',subagent_type:type,run_in_background:false}}]:[{type:'text',text:'AUDIT_OK'}];stop=type?'tool_use':'end_turn';
    } else if (bypassAgentChild) {
      active.childRequests=(active.childRequests||0)+1;
      const writing=active.childRequests%2===1;
      content=writing?[{type:'tool_use',id:'bypass_write_'+active.childRequests,name:'Write',input:{file_path:join(active.dir,'bypass-agent.txt'),content:'MUST_NOT_WRITE'}}]:[{type:'text',text:'BYPASS_CHILD_DONE'}];stop=writing?'tool_use':'end_turn';
    } else if(active.case.startsWith('agent-bypass-')) {
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      let step,text='AUDIT_OK';
      if(n===1)step={name:agentName,input:{prompt:'BYPASS_CHILD_START',description:'Blocked bypass fixture',subagent_type:'bypasser',run_in_background:true}};
      else if(n===2){while((active.childRequests??0)<2)await delay(20);await delay(50);const all=JSON.stringify(body.messages);const id=all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)?.[1];assert.ok(id,'agent id not returned');step={name:'SendMessage',input:{to:id,message:'BYPASS_CHILD_RESUME',summary:'Resume blocked bypass fixture'}};}
      content=step?[{type:'tool_use',id:'bypass_agent_'+n,...step}]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-custom-fork') {
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      let step;
      if(n===1)step={name:agentName,input:{prompt:'CHILD_CUSTOM_FORK_LAUNCH',description:'Custom fork fixture',subagent_type:'fork',run_in_background:false}};
      else if(n===2){const all=JSON.stringify(body.messages);const id=all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)?.[1];assert.ok(id,'agent id not returned');step={name:'SendMessage',input:{to:id,message:'CHILD_CUSTOM_FORK_RESUME',summary:'Resume custom fixture'}};}
      else if((active.childRequests||0)<4)step={name:'Bash',input:{command:'sleep 0.2',description:'Await resumed fixture'}};
      content=step?[{type:'tool_use',id:'parent_'+n,...step}]:[{type:'text',text:'AUDIT_OK'}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-nested' && body.tools?.length) {
      // Each agent's prompt carries a marker; routing keys off what its own transcript contains.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);
      const spawn=prompt=>({name:agentName,input:{prompt,description:'Nested spawn fixture',subagent_type:'general-purpose',run_in_background:false}});
      let step=null,text='AUDIT_OK';
      if(/nesting limit reached/.test(all))text='DEPTH2_DONE';
      else if(all.includes('DEPTH2_DONE'))text='DEPTH1_DONE';
      else if(all.includes('DEPTH1_DONE'))text='AUDIT_OK';
      else if(all.includes('NEST_DEPTH_2'))step=spawn('NEST_DEPTH_3');
      else if(all.includes('NEST_DEPTH_1'))step=spawn('NEST_DEPTH_2');
      else step=spawn('NEST_DEPTH_1');
      content=step?[{type:'tool_use',id:'nest_'+n,...step}]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case.startsWith('agent-owned-') && body.tools?.length) {
      // Background parent spawns a background grandchild and stops at once;
      // the grandchild is slow, so the parent must wait to read its result.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      const spawn=(id,prompt)=>({type:'tool_use',id,name:agentName,input:{prompt,description:'Owned result fixture',subagent_type:'general-purpose',run_in_background:true}});
      let step=null,text;
      if(first.includes('OWNED_GRANDCHILD')){await delay(1000);text='GRANDCHILD_RESULT_42';}
      else if(first.includes('OWNED_PARENT'))all.includes('"tool_use_id":"owned_g"')?text=all.includes('GRANDCHILD_RESULT_42')?'PARENT_SAW_CHILD':'PARENT_MISSED_CHILD':step=spawn('owned_g','OWNED_GRANDCHILD');
      else if(!all.includes('"tool_use_id":"owned_p"'))step=spawn('owned_p','OWNED_PARENT');
      else text=all.includes('PARENT_SAW_CHILD')?'AUDIT_OK':'WAITING_FOR_PARENT';
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(/^agent-(schema|stop-cap)/.test(active.case) && body.tools?.length) {
      // Main thread spawns a sync (agent-schema) or background (agent-schema-bg)
      // subagent with a schema; the child first ends its turn without
      // StructuredOutput (the SubagentStop hook must nag), then calls it. The
      // result must reach the main thread as structured_output — inline for
      // sync, via the completion notification for background.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      let step=null,text;
      if(first.includes('SCHEMA_CHILD_FIXTURE')){
        if(active.case.startsWith('agent-stop-cap') || !all.includes('SCHEMA_IGNORE_ONCE'))text='SCHEMA_IGNORE_ONCE';
        else if(!all.includes('"tool_use_id":"schema_out"'))step={type:'tool_use',id:'schema_out',name:'StructuredOutput',input:{ok:true,answer:'SCHEMA_ANSWER_42'}};
        // A failed call AFTER the valid one: extraction must keep the
        // validated object, and the stop hook must not nag again.
        else if(!all.includes('"tool_use_id":"schema_bad"'))step={type:'tool_use',id:'schema_bad',name:'StructuredOutput',input:{ok:true,answer:42}};
        else text='CHILD_DONE';
      }
      else if(!all.includes('"tool_use_id":"schema_p"'))step={type:'tool_use',id:'schema_p',name:agentName,input:{prompt:'SCHEMA_CHILD_FIXTURE',description:'Schema fixture',subagent_type:'general-purpose',run_in_background:active.case.endsWith('-bg'),schema:active.case.startsWith('agent-stop-cap') ? undefined : {type:'object',properties:{ok:{type:'boolean'},answer:{type:'string'}},required:['ok','answer']}}};
      else text=all.includes('SCHEMA_ANSWER_42')?'AUDIT_OK':(active.case.endsWith('-bg')?'WAITING_FOR_CHILD':'SCHEMA_MISSING');
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-budget' && body.tools?.length) {
      // A background child spends past --max-budget-usd while the main loop is
      // idle, then tries to spawn a grandchild; the spawn must be refused.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      const has=id=>all.includes(`"tool_use_id":"${id}"`);
      const spawn=(id,prompt,background)=>({type:'tool_use',id,name:agentName,input:{prompt,description:'Budget fixture',subagent_type:'general-purpose',run_in_background:background}});
      let step=null,text;
      if(first.includes('BUDGET_GRANDCHILD')){active.grandchildRequests=(active.grandchildRequests||0)+1;text='GRANDCHILD_DONE';}
      else if(first.includes('BUDGET_CHILD')){
        if(!has('budget_spend')){active.spend=true;step={type:'tool_use',id:'budget_spend',name:'Bash',input:{command:'true',description:'Spend the budget'}};}
        else if(!has('budget_g'))step=spawn('budget_g','BUDGET_GRANDCHILD',false);
        else text='CHILD_DONE';
      }
      else if(!has('budget_p'))step=spawn('budget_p','BUDGET_CHILD',true);
      else text=all.includes('CHILD_DONE')?'AUDIT_OK':'WAITING_FOR_CHILD';
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-budget-resume' && body.tools?.length) {
      // A finished agent is resumed by SendMessage after the budget is spent;
      // resuming must be refused like a fresh spawn.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      const has=id=>all.includes(`"tool_use_id":"${id}"`);
      const spawn=(id,prompt)=>({type:'tool_use',id,name:agentName,input:{prompt,description:'Budget resume fixture',subagent_type:'general-purpose',run_in_background:true}});
      let step=null,text;
      if(first.includes('RESUME_TARGET')){if(all.includes('RESUME_AGAIN'))active.resumedRequests=(active.resumedRequests||0)+1;text='TARGET_DONE';}
      else if(first.includes('RESUME_SPENDER')){
        if(!has('budget_spend')){active.spend=true;step={type:'tool_use',id:'budget_spend',name:'Bash',input:{command:'true',description:'Spend the budget'}};}
        else if(!has('budget_msg'))step={type:'tool_use',id:'budget_msg',name:'SendMessage',input:{to:first.match(/RESUME_SPENDER (\S+)/)[1],message:'RESUME_AGAIN',summary:'Resume target'}};
        else text='SPENDER_DONE';
      }
      else if(!has('budget_a'))step=spawn('budget_a','RESUME_TARGET');
      else if(!all.includes('TARGET_DONE'))text='WAITING_FOR_TARGET';
      else if(!has('budget_b'))step=spawn('budget_b',`RESUME_SPENDER ${all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)[1]}`);
      else text='WAITING_FOR_SPENDER';
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-stop-pending' && body.tools?.length) {
      // The parent is stopped while its grandchild spawn waits on the worktree
      // hook; the spawn must not start an agent its stopped parent cannot own.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      const has=id=>all.includes(`"tool_use_id":"${id}"`);
      let step=null,text;
      if(first.includes('PENDING_GRANDCHILD')){active.grandchildRequests=(active.grandchildRequests||0)+1;text='GRANDCHILD_DONE';}
      else if(first.includes('PENDING_PARENT'))step=has('pending_g')?{type:'tool_use',id:'parent_busy',name:'Bash',input:{command:'sleep 8',description:'Stay busy'}}:{type:'tool_use',id:'pending_g',name:agentName,input:{prompt:'PENDING_GRANDCHILD',description:'Pending fixture',subagent_type:'general-purpose',run_in_background:true,isolation:'worktree'}};
      else if(!has('pending_p'))step={type:'tool_use',id:'pending_p',name:agentName,input:{prompt:'PENDING_PARENT',description:'Pending fixture',subagent_type:'general-purpose',run_in_background:true}};
      else if(!has('pending_stop')){
        if(!existsSync(join(active.dir,'wt-started')))step={type:'tool_use',id:'pending_wait_'+active.requests.length,name:'Bash',input:{command:'sleep 0.3',description:'Wait for the worktree hook'}};
        else step={type:'tool_use',id:'pending_stop',name:'TaskStop',input:{task_id:all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)?.[1]}};
      } else if(!has('pending_settle'))step={type:'tool_use',id:'pending_settle',name:'Bash',input:{command:'sleep 4',description:'Outlast the worktree hook'}};
      else text='AUDIT_OK';
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='agent-cascade-stop' && body.tools?.length) {
      // Stopping a background parent must stop the grandchild it spawned; the
      // grandchild's reply is slow, so a survivor would deliver GRANDCHILD_DONE.
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const all=JSON.stringify(body.messages);const first=textOf(body.messages[0]?.content);
      const has=id=>all.includes(`"tool_use_id":"${id}"`);
      const spawn=(id,prompt)=>({type:'tool_use',id,name:agentName,input:{prompt,description:'Cascade fixture',subagent_type:'general-purpose',run_in_background:true}});
      let step=null,text;
      if(first.includes('CASCADE_GRANDCHILD')){active.grandchildRequests=(active.grandchildRequests||0)+1;await delay(3000);text='GRANDCHILD_DONE';}
      else if(first.includes('CASCADE_PARENT'))step=has('cascade_g')?{type:'tool_use',id:'parent_busy',name:'Bash',input:{command:'sleep 8',description:'Stay busy'}}:spawn('cascade_g','CASCADE_GRANDCHILD');
      else if(!has('cascade_p'))step=spawn('cascade_p','CASCADE_PARENT');
      else if(!has('cascade_stop')){
        if(!active.grandchildRequests)step={type:'tool_use',id:'cascade_wait_'+active.requests.length,name:'Bash',input:{command:'sleep 0.3',description:'Wait for grandchild'}};
        else step={type:'tool_use',id:'cascade_stop',name:'TaskStop',input:{task_id:all.match(/agentId:\s*([a-zA-Z0-9_-]+)/)?.[1]}};
      } else if(!has('cascade_settle'))step={type:'tool_use',id:'cascade_settle',name:'Bash',input:{command:'sleep 4',description:'Outlast the grandchild'}};
      else text='AUDIT_OK';
      content=step?[step]:[{type:'text',text}];stop=step?'tool_use':'end_turn';
    } else if (child) {
      active.childRequests=(active.childRequests||0)+1;
      content=active.childRequests===1?[{type:'tool_use',id:'child_read',name:'Read',input:{file_path:join(active.dir,'fixture.txt')}}]:[{type:'text',text:'CHILD_'},{type:'text',text:'DONE'}];stop=active.childRequests===1?'tool_use':'end_turn';
    } else if(active.case==='task-crud'){
      const steps=[{name:'TaskCreate',input:{subject:'HARNESS_TASK_PROBE',description:'Isolated CRUD'}},{name:'TaskUpdate',input:{taskId:'1',status:'in_progress'}},{name:'TaskGet',input:{taskId:'1'}},{name:'TaskUpdate',input:{taskId:'1',status:'completed'}},{name:'TaskList',input:{}}];
      const step=steps[n-1];content=step?[{type:'tool_use',id:'task_'+n,...step}]:[{type:'text',text:'AUDIT_OK'}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='task-metadata-race'){
      if(n===1){content=[{type:'tool_use',id:'create',name:'TaskCreate',input:{subject:'HARNESS_METADATA_RACE',description:'Concurrent field merge'}}];stop='tool_use'}
      else if(n===2){content=[{type:'tool_use',id:'alpha',name:'TaskUpdate',input:{taskId:'1',metadata:{alpha:1}}},{type:'tool_use',id:'beta',name:'TaskUpdate',input:{taskId:'1',metadata:{beta:2}}}];stop='tool_use'}
      else content=[{type:'text',text:'AUDIT_OK'}];
    } else if(active.case==='task-dependency-race'){
      if(n<=3){content=[{type:'tool_use',id:'create_'+n,name:'TaskCreate',input:{subject:'DEPENDENCY_'+n,description:'Concurrent graph'}}];stop='tool_use'}
      else if(n===4){content=[{type:'tool_use',id:'block_b',name:'TaskUpdate',input:{taskId:'1',addBlocks:['2']}},{type:'tool_use',id:'block_c',name:'TaskUpdate',input:{taskId:'1',addBlocks:['3']}}];stop='tool_use'}
      else content=[{type:'text',text:'AUDIT_OK'}];
    } else if(active.case==='goal-child-usage'){
      const agentName=body.tools.find(t=>t.name==='Task'||t.name==='Agent')?.name||'Task';
      const steps=[{name:agentName,input:{prompt:'CHILD_USAGE_FIXTURE',description:'Read fixture',subagent_type:'general-purpose',run_in_background:false}}];
      const step=steps[n-1];content=step?[{type:'tool_use',id:'goal_'+n,...step}]:[{type:'text',text:'AUDIT_OK'}];stop=step?'tool_use':'end_turn';
    } else if(active.case==='small-window-overflow' && n<=2) {
      content=[{type:'tool_use',id:'small_output_'+n,name:'Bash',input:{command:n===1?'echo prior-round':"head -c 24000 /dev/zero | tr '\\0' x",description:'Generate bounded fixture output'}}];stop='tool_use';
    } else if (summary) {
      active.summaries++;
      assert.ok(JSON.stringify(body.messages).includes(sentinel), 'summary request lost original constraint');
      content = [{ type: 'text', text: `<summary>Original project constraint: ${sentinel}. Continue the active task; bulky pasted data is omitted.</summary>` }];
      if (active.case === 'compact-summary-cutoff-overflow' && !lastText.includes('Give the whole summary again')) {
        content = [{ type: 'text', text: '<summary>Incomplete summary' }];
        stop = 'max_tokens';
      }
      // A resumed tail lacks the opening tag; the head reply must stay the summary.
      if (active.case === 'compact-summary-resume-overflow') {
        content = [{ type: 'text', text: lastText.startsWith('Output token limit hit') ? 'TAIL_FRAGMENT and next steps.</summary>' : `<summary>SUMMARY_HEAD ${sentinel}. Continue the active task` }];
        if (!lastText.startsWith('Output token limit hit')) stop = 'max_tokens';
      }
    } else if (active.case === 'gateway-model-name' && n === 1) {
      content = [{ type: 'tool_use', id: 'gateway_read', name: 'Read', input: { file_path: join(active.dir, 'fixture.txt') } }]; stop = 'tool_use';
    } else if (active.case === 'large-output') {
      content = [{ type: 'text', text: 'Z'.repeat(180000) }];
    } else if (active.case === 'compact-resume' && active.phase === 'resume') {
      if (raw.length > 500_000) {
        active.oversized++;
        error(400, 'invalid_request_error', 'prompt is too long');
        return;
      }
      assert.ok(raw.includes(sentinel), 'postcompact request lost original constraint');
      content = [{ type: 'text', text: 'AUDIT_OK' }];
    } else if ((['malformed', 'tombstone-resume'].includes(active.case) && n === 1) || (active.case === 'alternating' && n <= 8 && n % 2 === 1)) {
      content = [{ type: 'text', text: 'Calling a tool now.' }]; stop = 'tool_use';
    } else if ((active.case === 'empty' && n === 1) || (active.case === 'alternating' && n <= 8 && n % 2 === 0)) {
      content = [];
    } else if (active.case.startsWith('tool-input-') && active.phase !== 'resume' && !body.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result' && b.tool_use_id === 'write_original'))) {
      content = [{ type: 'thinking', thinking: 'Local input preservation fixture.', signature: 'synthetic-input-signature' }, { type: 'tool_use', id: 'write_original', name: 'Write', input: { file_path: join(active.dir, 'normalized.txt'), content: 'KEEP_TRAILING_SPACES  \n' } }]; stop = 'tool_use';
    } else if (active.case === 'truncated' && n === 1) {
      content = [{ type: 'text', text: 'PARTIAL_' }];
    } else if (active.case === 'stale-signature' && n === 1) {
      content = [{ type: 'thinking', thinking: 'plan', signature: 'sig' }, { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: join(active.dir, 'fixture.txt') } }]; stop = 'tool_use';
    } else if (active.case === 'stale-signature' && n === 2) {
      error(400, 'invalid_request_error', 'messages.1.content.0: Invalid `signature` in `thinking` block');
      return;
    } else if (active.case === 'stale-signature' && n === 3) {
      content = [{ type: 'thinking', thinking: '', signature: 'fresh-sig' }, { type: 'tool_use', id: 'toolu_fresh', name: 'Read', input: { file_path: join(active.dir, 'fixture.txt') } }]; stop = 'tool_use';
    } else if (active.case === 'hook-stop-cap') {
      content = [{ type: 'text', text: 'AUDIT_OK' }]; stop = 'end_turn';
    } else if (active.case === 'preserved-thinking' && n <= 3) {
      content = [{ type: 'thinking', thinking: '', signature: `pt-sig-${n}` }, { type: 'tool_use', id: `toolu_pt_${n}`, name: 'Read', input: { file_path: join(active.dir, `pt${n}.txt`) } }]; stop = 'tool_use';
    } else if ((active.case === 'schema-failed' && n === 1) || (active.case === 'schema-failed-twice' && n <= 2)) {
      content = [
        { type: 'text', text: 'Partial schema output.' },
        { type: 'tool_use', id: `toolu_schema_failed_${n}`, name: 'Bash', input: { command: 'printf ran > schema-ran.txt' } },
      ];
      stop = 'schema_enforcement_failed';
    } else if (active.case === 'refusal-tool' && n === 1) {
      content = [{ type: 'tool_use', id: 'toolu_refused', name: 'Read', input: { file_path: join(active.dir, 'fixture.txt') } }]; stop = 'refusal';
    } else if (active.case === 'refusal-thinking' && n === 1) {
      content = [{ type: 'thinking', thinking: '', signature: 'refused-sig' }]; stop = 'refusal';
    } else if ((active.case === 'refusal' && n === 1) || active.case === 'refusal-repeat') {
      content = [{ type: 'text', text: 'Partial answer.' }]; stop = 'refusal';
    } else if (active.case.startsWith('budget-')) {
      content = [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: 'printf started > started.txt; sleep 2; printf finished > finished.txt', timeout: 10000 } }]; stop = 'tool_use';
    } else if (active.case === 'auto-stage2-error' && mainTurn <= 4) {
      content = [{ type: 'tool_use', id: `toolu_${mainTurn}`, name: 'Bash', input: { command: `printf denied > denied-${mainTurn}.txt` } }]; stop = 'tool_use';
    } else if ((active.case === 'permission-deny' || active.case === 'deny-rule') && n === 1) {
      content = [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: { command: 'printf denied > denied.txt' } }]; stop = 'tool_use';
    } else if (active.case === 'background-deadline' && n <= 2) {
      // Job control deliberately puts sleep in a different process group, so
      // killing only the parent shell's group cannot satisfy this fixture.
      // Then wait long enough for the limit to fire while the turn stays open.
      content = [{ type: 'tool_use', id: `toolu_${n}`, name: 'Bash', input: n === 1
        ? { command: 'bash -c \'set -m; sleep 37.25 & { ps -o pgid= -p "$$"; ps -o pgid= -p "$(jobs -p)"; } > deadline-groups.txt; wait\'', run_in_background: true, timeout: 2000, description: 'Deadline fixture' }
        : { command: 'sleep 4', description: 'Wait past the deadline' } }]; stop = 'tool_use';
    } else if (active.case.startsWith('concurrency-') && n === 1) {
      content = [1, 2].map(i => ({ type: 'tool_use', id: 'write_' + i, name: 'Bash', input: { command: 'pwd' } })); stop = 'tool_use';
    } else if (active.case === 'auto-plan-race' && !body.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result' && b.tool_use_id === 'race_write'))) {
      content = [{ type: 'tool_use', id: 'race_write', name: 'Write', input: { file_path: join(active.dir, '..', 'auto-plan-race-target.txt'), content: 'MUST_NOT_WRITE' } }]; stop = 'tool_use';
    } else if (active.case.startsWith('cron-resume') && body.tools?.length && !summary) {
      const all = JSON.stringify(body.messages);
      const done = id => all.includes(`"tool_use_id":"${id}"`);
      const step = (id, name, input) => { content = [{ type: 'tool_use', id, name, input }]; stop = 'tool_use'; };
      if (done('resume_list')) content = [{ type: 'text', text: 'RESUME_DONE' }];
      else if (lastText.includes('RESUME_CHECK')) {
        // Past the 1 s poll after the source session (a 2 s process) ends.
        if (active.case === 'cron-resume-handover') await delay(4000);
        step('resume_list', 'CronList', {});
      }
      else if (done('resume_wake')) content = [{ type: 'text', text: 'SEEDED' }];
      else if (done('resume_delete')) step('resume_wake', 'ScheduleWakeup', { delaySeconds: active.case === 'cron-resume-missed' ? 60 : 3600, reason: 'e2e resume', prompt: '/loop RESUME_WAKE_MARKER' });
      else if (done('resume_create2')) step('resume_delete', 'CronDelete', { id: [...all.matchAll(/Scheduled recurring job (\w+) /g)].at(-1)?.[1] ?? 'missing' });
      else if (done('resume_create')) step('resume_create2', 'CronCreate', { cron: '*/30 * * * *', prompt: 'RESUME_DELETED_MARKER', recurring: true });
      else step('resume_create', 'CronCreate', { cron: '*/30 * * * *', prompt: 'RESUME_CRON_MARKER', recurring: true });
    } else if (active.case === 'cron-wakeup' && body.tools?.length && !summary) {
      const all = JSON.stringify(body.messages);
      const done = id => all.includes(`"tool_use_id":"${id}"`);
      const step = (id, name, input) => { content = [{ type: 'tool_use', id, name, input }]; stop = 'tool_use'; };
      const wake = { delaySeconds: 60, reason: 'e2e wakeup', prompt: '/loop WAKE_MARKER_77' };
      if (done('wake_stop')) content = [{ type: 'text', text: 'WAKE_DONE' }];
      else if (lastText.includes('WAKE_MARKER_77') && lastText.includes('ScheduleWakeup')) step('wake_stop', 'ScheduleWakeup', { stop: true });
      else if (done('wake_list')) content = [{ type: 'text', text: 'WAKE_ARMED' }];
      else if (done('wake_2')) step('wake_list', 'CronList', {});
      else if (done('wake_1')) step('wake_2', 'ScheduleWakeup', wake);
      else step('wake_1', 'ScheduleWakeup', wake);
    } else if (active.case.startsWith('cron') && body.tools?.length && !summary) {
      // Create a job that fires every minute, list it, wait for the fire, then delete it and list again.
      const all = JSON.stringify(body.messages);
      const done = id => all.includes(`"tool_use_id":"${id}"`);
      const step = (id, name, input) => { content = [{ type: 'tool_use', id, name, input }]; stop = 'tool_use'; };
      if (done('cron_list_2')) content = [{ type: 'text', text: 'CRON_DONE' }];
      else if (done('cron_delete')) step('cron_list_2', 'CronList', {});
      else if (lastText.includes('CRON_FIRE_MARKER_42')) step('cron_delete', 'CronDelete', { id: all.match(/Scheduled recurring job (\S+) /)?.[1] ?? 'missing' });
      else if (done('cron_list_1')) content = [{ type: 'text', text: 'AUDIT_OK' }];
      else if (done('cron_create')) step('cron_list_1', 'CronList', {});
      else step('cron_create', 'CronCreate', { cron: '* * * * *', prompt: active.case === 'cron-wrapper' ? '/loop 5m CRON_FIRE_MARKER_42' : 'CRON_FIRE_MARKER_42', recurring: true, ...(active.case === 'cron-durable' ? { durable: true } : {}) });
    } else if (active.case === 'monitor-after-turn' && n <= 2) {
      // The turn ends while the monitor still runs; lines that arrive during the
      // slow final response must reach the model before the monitor is stopped.
      if (n === 2) await delay(2500);
      content = n === 1
        ? [{ type: 'tool_use', id: 'monitor_start', name: 'Monitor', input: { command: 'echo AFTER_TURN_1; sleep 1; echo AFTER_TURN_2; sleep 60', description: 'fixture after-turn monitor', timeout_ms: 60000 } }]
        : [{ type: 'text', text: 'TURN_ONE_DONE' }];
      if (n === 1) stop = 'tool_use';
    } else if (active.case.startsWith('monitor') && n <= 2) {
      const start = active.case === 'monitor-timeout'
        ? { command: 'echo MONITOR_BEFORE_TIMEOUT; sleep 30', description: 'fixture timeout monitor', timeout_ms: 1000 }
        : active.case === 'monitor-persistent'
          // timeout_ms must be ignored: the second line arrives after it.
          ? { command: 'echo PERSIST_1; sleep 3; echo PERSIST_2', description: 'fixture persistent monitor', persistent: true, timeout_ms: 1000 }
          : { command: 'echo MONITOR_LINE_1; echo MONITOR_ERR_1 >&2; echo ' + 'x'.repeat(1200) + '; sleep 1; echo MONITOR_LINE_2; sleep 1; echo MONITOR_LINE_3', description: 'fixture monitor', timeout_ms: 60000 };
      content = n === 1
        ? [{ type: 'tool_use', id: 'monitor_start', name: 'Monitor', input: start }]
        : [{ type: 'tool_use', id: 'monitor_wait', name: 'Bash', input: { command: active.case === 'monitor-persistent' ? 'sleep 5' : 'sleep 4', description: 'Wait for monitor events' } }]; stop = 'tool_use';
    } else if (active.case.startsWith('openai-tool-image') && n === 1) {
      content = [
        { type: 'tool_use', id: 'read_image', name: 'Read', input: { file_path: join(active.dir, 'fixture.png') } },
        { type: 'tool_use', id: 'read_text', name: 'Read', input: { file_path: join(active.dir, 'fixture.txt') } },
      ]; stop = 'tool_use';
    } else if (active.case === 'request-body-with-media-overflow' && n === 2) {
      content = [{ type: 'tool_use', id: 'recent_image', name: 'Read', input: { file_path: join(active.dir, 'fixture.png') } }];
      stop = 'tool_use';
    } else if (active.case === 'pdf-batch-reject' && lastText.includes('Reattach the same PDF.')) {
      content = [{ type: 'tool_use', id: 'pdf_reattach', name: 'Read', input: { file_path: join(active.dir, 'rejected.pdf') } }];
      stop = 'tool_use';
    } else if (active.case === 'pdf-batch-reject' && (n === 1 || lastText.includes('Read a fresh batch.'))) {
      content = ['rejected', 'valid'].map(name => ({ type: 'tool_use', id: `pdf_${name}`, name: 'Read', input: { file_path: join(active.dir, `${name}.pdf`) } }));
      stop = 'tool_use';
    } else if (active.case === 'max-turns' || (active.case === 'read-repeat' && n <= 2) || ((active.case === 'read' || active.case === 'extra-body-sampling' || active.case.startsWith('mode-') || active.case.startsWith('openai-usage') || active.case === 'openai-tools' || active.case.startsWith('openai-max-tokens') || active.case.startsWith('openai-responses') || active.case.endsWith('-overflow') || active.case.startsWith('hook-')) && n === 1) || (active.case === 'compact-resume' && n <= 3) || (active.case === 'field-reject' && n === 2)) {
      content = [
        ...(active.case === 'compact-resume' ? [{ type: 'text', text: 'prior-context '.repeat(5000) }] : []),
        // GPT and Kimi fill optional arguments with "" (pages: "" must not fail Read).
        { type: 'tool_use', id: `toolu_${n}`, name: 'Read', input: { file_path: join(active.dir, active.case === 'bedrock-media-overflow' ? 'fixture.png' : 'fixture.txt'), ...((active.case === 'read' || active.case.startsWith('openai-responses')) && { pages: '' }) } },
        ...(active.case === 'openai-responses' ? [{ type: 'tool_use', id: 'read_image', name: 'Read', input: { file_path: join(active.dir, 'fixture.png') } }] : []),
        ...(active.case.startsWith('openai-responses') ? [{ type: 'tool_use', id: 'clear_task', name: 'TaskUpdate', input: { taskId: '1', description: '', owner: '' } }] : []),
      ]; stop = 'tool_use';
    } else {
      content = [{ type: 'text', text: 'AUDIT_OK' }];
    }
    // gateway-model-name: the gateway names another model than requested and reports a near-full context.
    const gateway = active.case === 'gateway-model-name';
    const msg = { id: `msg_${active.requests.length}`, type: 'message', role: 'assistant', model: gateway ? 'claude-opus-5-5' : body.model, content, stop_reason: stop, stop_sequence: null, usage: active.spend ? (active.spend=false,{input_tokens:100000,output_tokens:1}) : child ? {input_tokens:1,output_tokens:1,cache_read_input_tokens:5000,cache_creation_input_tokens:4000} : harness ? {input_tokens:1,output_tokens:1} : (gateway || active.case === 'plan-compact-overflow') && n === 1 && !summary ? {input_tokens:190000,output_tokens:10} : {input_tokens:100,output_tokens:10} };
    if (responses) {
      // Sign in with ChatGPT transport: every turn opens with an encrypted
      // reasoning item, which the next request must replay.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const emit = data => res.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
      const items = [
        { type: 'reasoning', id: `rs_${n}`, summary: [{ type: 'summary_text', text: `REASONING_SUMMARY_${n}` }], encrypted_content: `ENC_${n}` },
        ...content.map(b => b.type === 'tool_use'
          ? { type: 'function_call', id: `fc_${n}`, call_id: b.id, name: b.name, arguments: JSON.stringify(b.input) }
          : { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: b.text }] }),
      ];
      items.forEach((item, output_index) => {
        emit({ type: 'response.output_item.added', output_index, item: item.type === 'reasoning' ? { type: 'reasoning', id: item.id, summary: [] } : item.type === 'function_call' ? { ...item, arguments: '' } : { ...item, content: [] } });
        if (item.type === 'reasoning') emit({ type: 'response.reasoning_summary_text.delta', output_index, summary_index: 0, delta: item.summary[0].text });
        if (item.type === 'function_call') emit({ type: 'response.function_call_arguments.delta', output_index, delta: item.arguments });
        if (item.type === 'message') emit({ type: 'response.output_text.delta', output_index, content_index: 0, delta: item.content[0].text });
        emit({ type: 'response.output_item.done', output_index, item });
      });
      emit({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 200, input_tokens_details: { cached_tokens: 120 }, output_tokens: 20 } } });
      res.end();
      return;
    }
    if (openai) {
      if (active.case === 'openai-usage-nonstream' && body.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ error: { message: 'Scripted non-streaming fallback' } })}\n\n`);
        return;
      }
      const text = textOf(content) || null;
      const toolCalls = content.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } }));
      const finish = toolCalls.length ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: msg.usage.input_tokens, completion_tokens: msg.usage.output_tokens, total_tokens: msg.usage.input_tokens + msg.usage.output_tokens, ...(active.case.startsWith('openai-usage') && { prompt_tokens_details: { cached_tokens: 60 } }) };
      if (!body.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: msg.id, object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: text, ...(toolCalls.length && { tool_calls: toolCalls }) }, finish_reason: finish }], usage }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta, finish_reason = null, extra = {}) => res.write(`data: ${JSON.stringify({ id: msg.id, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason }], ...extra })}\n\n`);
      chunk({ role: 'assistant', content: text, ...(toolCalls.length && { tool_calls: toolCalls.map((tc, index) => ({ index, ...tc })) }) });
      chunk({}, finish, { usage });
      res.end('data: [DONE]\n\n');
      return;
    }
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(msg)); return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    emit('message_start', { type: 'message_start', message: { ...msg, content: [], stop_reason: null, usage: {...msg.usage,output_tokens:0} } });
    for (const [index, block] of content.entries()) {
      if (block.type === 'thinking') {
        emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: block.thinking } });
        emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } });
        emit('content_block_stop', { type: 'content_block_stop', index });
        continue;
      }
      emit('content_block_start', { type: 'content_block_start', index, content_block: block.type === 'text' ? { type: 'text', text: '' } : { ...block, input: {} } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: block.type === 'text' ? { type: 'text_delta', text: block.text } : { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      emit('content_block_stop', { type: 'content_block_stop', index });
    }
    if (active.case === 'budget-streaming') {
      for (let i = 0; i < 100 && !existsSync(join(active.dir, 'started.txt')); i++) await delay(20);
    }
    // The connection drops after output: no stop reason, no message_stop.
    if (active.case === 'truncated' && n === 1) { res.end(); return; }
    if (active.case === 'agent-custom-fork' && child) await delay(400);
    if (active.case === 'tombstone-resume' && active.phase === 'seed' && n === 1) {
      const projects = join(active.dir, 'config', 'projects');
      for (let i = 0; i < 100 && !active.persistedBeforeDelta; i++) {
        const paths = existsSync(projects) ? readdirSync(projects, { recursive: true }) : [];
        active.persistedBeforeDelta = paths.some(path => path.endsWith('.jsonl') &&
          readFileSync(join(projects, path), 'utf8').split('\n').some(line =>
            line.includes('Calling a tool now.') && line.includes('"stop_reason":null')));
        if (!active.persistedBeforeDelta) await delay(20);
      }
    }
    emit('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: {output_tokens:msg.usage.output_tokens} });
    emit('message_stop', { type: 'message_stop' });
    res.end();
  } catch (error) {
    active.transportError = String(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const results = [];
const children = new Set();
const killChildren = () => {
  for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
};
for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
  process.on(sig, () => { killChildren(); process.exit(code); });
}

async function run(executable, scenario, extra = [], input = 'Run the local loop fixture.') {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT'].includes(k)));
  Object.assign(env, {
    ...((scenario==='hook-stop-cap' || scenario.startsWith('agent-stop-cap')) && {CLAUDE_CODE_STOP_HOOK_BLOCK_CAP:'1'}),
    ...(scenario==='blocking-limit' && {DISABLE_AUTO_COMPACT:'1'}),
    ...(scenario === 'plan-compact-overflow' && { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '10' }),
    // [1m] is a real opt-in on Opus 4.6 (inert, and stripped, on newer Opus).
    ...(scenario==='opus-1m-cache-off' && {DISABLE_PROMPT_CACHING_OPUS:'1', ANTHROPIC_DEFAULT_OPUS_MODEL:'claude-opus-4-6'}),
    ...(scenario === 'agent-bypass-blocked' && { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }),
    ...(scenario === 'mode-bypass-off' && { NOA_CLAUDE_BASH_FIRST: '0' }),
    ...(scenario === 'cron-disabled' && { CLAUDE_CODE_DISABLE_CRON: '1' }),
    ...(scenario === 'mode-bypass' && { NOA_CLAUDE_BASH_FIRST: '1', NOA_CLAUDE_BASH_FIRST_VARIANT: 'relaxed' }),
    // The upstream identity policy trusts the local base URL's model id, so Opus 5.5 gets the default steer with no override.
    ...((scenario === 'mode-bypass-opus55' || scenario === 'mode-bypass-opus56') && { NOA_CLAUDE_THIRD_PARTY_PROMPT_POLICY: 'upstream' }),
    // Size-based microcompact fires on the second large tool result here.
    ...(scenario==='preserved-thinking' && {CLAUDE_CODE_SIZE_MICROCOMPACT_PCT:'1', CLAUDE_CODE_SIZE_MICROCOMPACT_KEEP:'1'}),
    ...(scenario==='mandatory-thinking' && {NOA_CLAUDE_PROVIDER_THINKING_MODELS:'kimi/k3.1-pro', NOA_CLAUDE_PROVIDER_REJECTS_DISABLED_THINKING_MODELS:'kimi/k3.1-pro', CLAUDE_CODE_DISABLE_THINKING:'1'}),
    CLAUDE_CONFIG_DIR: join(active.dir, 'config'), ANTHROPIC_API_KEY: 'local-e2e-dummy', ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_MODEL: modelFor(scenario), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    ...(apiFailures[scenario] && { CLAUDE_CODE_MAX_RETRIES: '1' }),
    ...(scenario === 'field-reject' && { CLAUDE_CODE_EXTRA_METADATA: '{"team":"fixture"}' }),
    // The API only reports schema_enforcement_failed for an output format or a strict tool.
    ...(scenario.startsWith('schema-failed') && { CLAUDE_CODE_EXTRA_BODY: '{"output_config":{"format":{"type":"json_schema","schema":{"type":"object"}}}}' }),
    ...(scenario === 'extra-body-sampling' && { CLAUDE_CODE_EXTRA_BODY: '{"temperature":0.2,"top_p":0.5,"top_k":5,"stop_sequences":["EXTRA_BODY_STOP"]}' }),
    // Sampling fields are dropped for the first-party API only, so keep that identity and proxy to the mock.
    ...(scenario === 'extra-body-sampling' && { ANTHROPIC_BASE_URL: 'http://api.anthropic.com', HTTP_PROXY: baseUrl, NO_PROXY: '', no_proxy: '' }),
    ...(scenario.startsWith('openai-') && { CLAUDE_CODE_USE_OPENAI: '1', OPENAI_BASE_URL: `${baseUrl}/v1`, OPENAI_API_KEY: 'local-e2e-dummy' }),
    ...(scenario === 'openai-tool-image' && { CLAUDE_CODE_OPENAI_TOOL_RESULT_IMAGES: '1' }),
    ...(scenario.startsWith('openai-responses') && { NOA_CLAUDE_OPENAI_AUTH: 'chatgpt' }),
    ...(scenario === 'openai-responses-effort' && { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' }),
    // A local base URL is not first party, so effort is only sent when forced on.
    ...(scenario.startsWith('agent-effort') && { CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1' }),
    ...((scenario === 'agent-effort-plan' || scenario === 'plan-compact-overflow') && { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-6' }),
    CLAUDE_CODE_TASK_LIST_ID: 'harness-probe', NOA_CLAUDE_STREAMING_TOOL_EXECUTION: ['budget-nonstream', 'concurrency-nonstream'].includes(scenario) ? '0' : '1', FALLBACK_FOR_ALL_PRIMARY_MODELS: '1', CLAUDE_CODE_EAGER_FLUSH: '1',
  });
  if (scenario.startsWith('openai-responses')) {
    mkdirSync(join(env.CLAUDE_CONFIG_DIR, 'tasks', 'harness-probe'), { recursive: true });
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'tasks', 'harness-probe', '1.json'), JSON.stringify({ id: '1', subject: 'Clear optional fields', description: 'before', owner: 'fixture-owner', status: 'pending', blocks: [], blockedBy: [] }));
    writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'chatgpt-auth.json'), JSON.stringify({ hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000', clientId: 'e2e-client', accessToken: 'e2e-chatgpt-access', refreshToken: 'e2e-chatgpt-refresh', expiresAt: Date.now() + 3_600_000 }));
  }
  // Cron fires only while input stays open, so those cases stream their input.
  const streamingInput = scenario.startsWith('budget-') || scenario === 'auto-plan-race' || scenario.startsWith('cron');
  const harness = scenario.startsWith('task-') || scenario === 'goal-child-usage' || scenario==='agent-custom-fork' || scenario.startsWith('agent-bypass-') || scenario.startsWith('agent-effort') || scenario==='agent-nested' || scenario.startsWith('agent-owned-') || scenario==='agent-cascade-stop' || scenario==='agent-stop-pending' || scenario.startsWith('agent-budget') || /^agent-(schema|stop-cap)/.test(scenario);
  // Hooks are off under --bare, so the hook scenario runs the full startup path.
  // --bare drops run_in_background, so the deadline scenario needs the full startup path too.
  // --bare also keeps only the simple tools, so openai-tools runs it to keep WebFetch and ToolSearch.
  const command = [...(scenario === 'pdf-batch-reject' || scenario.startsWith('hook-') || scenario.startsWith('mode-') || scenario === 'auto-plan-race' || scenario === 'auto-stage2-error' || scenario.startsWith('concurrency-') ||scenario.startsWith('tool-input-') || scenario === 'background-deadline' || scenario.startsWith('monitor') || scenario.startsWith('cron') || scenario === 'openai-tools' || scenario.startsWith('openai-responses') || harness ? [] : ['--bare']), '--print', '--verbose', '--output-format', 'stream-json', '--model', modelFor(scenario), '--strict-mcp-config', '--setting-sources', '', '--permission-mode', 'dontAsk', '--tools', harness ? (scenario==='agent-custom-fork'?'Read,Bash,Task,SendMessage':scenario.startsWith('agent-bypass-')?'Task,SendMessage,Write':scenario.startsWith('agent-effort')?'Task':scenario==='goal-child-usage'?'Read,Task,goal':scenario.startsWith('agent-owned-')?'Task,Bash,Monitor':scenario==='agent-nested'||/^agent-(schema|stop-cap)/.test(scenario)?'Task':scenario==='agent-cascade-stop'||scenario==='agent-stop-pending'?'Task,Bash,TaskStop':scenario==='agent-budget'?'Task,Bash':scenario==='agent-budget-resume'?'Task,Bash,SendMessage':'TaskCreate,TaskUpdate,TaskGet,TaskList') : scenario.startsWith('tool-input-') ? 'Read,Bash,Write' : scenario.startsWith('monitor') ? 'Bash,Monitor' : scenario.startsWith('cron') ? 'Read,CronCreate,CronDelete,CronList,ScheduleWakeup' : scenario === 'openai-tools' ? 'Read,Bash,WebFetch,ToolSearch' : scenario.startsWith('openai-responses') ? 'Read,Bash,TaskUpdate' : scenario.startsWith('mode-') ? 'Read,Bash,Edit,Write,Glob,Grep' : scenario === 'auto-plan-race' ? 'Read,Bash,Write' : 'Read,Bash', '--max-turns', harness ? '8' : scenario === 'hook-stop-cap' ? '12' : scenario === 'compact-resume' ? '6' : scenario === 'read-repeat' ? '3' : scenario === 'stale-signature' ? '3' : scenario === 'preserved-thinking' ? '5' : scenario === 'background-deadline' || scenario.startsWith('monitor') || scenario === 'small-window-overflow' || scenario === 'request-body-with-media-overflow' ? '4' : scenario === 'auto-stage2-error' || scenario.startsWith('cron') ? '6' : '2'];
  if (!scenario.startsWith('tool-input-') && scenario !== 'compact-resume' && scenario !== 'pdf-batch-reject' && scenario !== 'tombstone-resume' && scenario !== 'stale-signature' && scenario!=='agent-custom-fork' && !scenario.startsWith('agent-bypass-') && scenario!=='agent-budget-resume' && scenario!=='goal-child-usage' && !scenario.startsWith('cron-resume')) command.push('--no-session-persistence');
  if (scenario.startsWith('tool-input-')) command.push('--allowedTools', 'Write');
  if (scenario === 'fallback') command.push('--fallback-model', 'claude-haiku-4-5');
  // An allow rule that the narrower deny rule must still beat.
  if (scenario === 'deny-rule') command.push('--allowedTools', 'Bash', '--disallowedTools', 'Bash(printf:*)');
  if (scenario === 'background-deadline' || scenario === 'small-window-overflow' || scenario === 'schema-failed' || scenario === 'schema-failed-twice') command.push('--allowedTools', 'Bash');
  if (scenario === 'agent-cascade-stop') command.push('--allowedTools', 'Bash,TaskStop');
  // A slow worktree hook holds the parent inside its Agent call while it is stopped.
  if (scenario === 'agent-stop-pending') command.push('--allowedTools', 'Bash,TaskStop', '--settings', JSON.stringify({ hooks: { WorktreeCreate: [{ hooks: [{ type: 'command', command: `touch '${join(active.dir, 'wt-started')}'; sleep 2; mkdir -p '${join(active.dir, 'wt')}'; echo '${join(active.dir, 'wt')}'` }] }] } }));
  if (scenario.startsWith('agent-budget')) command.push('--allowedTools', 'Bash', '--max-budget-usd', '0.01');
  if (scenario === 'agent-owned-auto' || scenario === 'auto-plan-race' || scenario === 'auto-stage2-error') command[command.indexOf('dontAsk')] = 'auto';
  if (scenario === 'auto-plan-race' || scenario === 'auto-stage2-error') command.push('--settings', JSON.stringify({ skipAutoPermissionPrompt: true }));
  // opusplan runs Opus in plan mode, so an inherit subagent shares the main loop's model.
  if (scenario === 'agent-effort-plan' || scenario === 'plan-compact-overflow') command[command.indexOf('dontAsk')] = 'plan';
  if (scenario === 'mode-auto' || scenario.startsWith('mode-bypass')) command[command.indexOf('dontAsk')] = scenario === 'mode-auto' ? 'auto' : 'bypassPermissions';
  if (scenario.startsWith('mode-bypass')) command.push('--dangerously-skip-permissions');
  if (scenario==='hook-output' || scenario==='hook-output-null') command.push('--settings',JSON.stringify({hooks:{PostToolUse:[{matcher:'Read',hooks:[{type:'command',command:`echo '${JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',updatedToolOutput:scenario==='hook-output-null'?null:'HOOK_REDACTED',updatedMCPToolOutput:'LEGACY_MUST_NOT_WIN'}})}'`}]}]}}));
  if (scenario.startsWith('agent-stop-cap')) command.push('--settings', JSON.stringify({ hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'echo CHILD_REJECTED >&2; exit 2' }] }] } }));
  if (scenario === 'hook-stop-cap') command.push('--settings', JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo rejected >&2; exit 2' }] }] } }));
  if (scenario === 'hook-block') command.push('--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'printf ran > hook-ran.txt; echo HOOK_BLOCKED_42 >&2; exit 2' }] }] } }));
  if (scenario === 'hook-composition') command.push('--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Read', hooks: [
    { type: 'command', command: 'printf ran > hook-ran.txt; echo HOOK_BLOCKED_42 >&2; exit 2' },
    { type: 'command', command: `sleep 0.05; echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}'` },
  ] }] } }));
  if (scenario.startsWith('concurrency-')) {
    writeFileSync(join(active.dir, 'rewrite-hook.cjs'), `let raw='';process.stdin.on('data',b=>raw+=b);process.stdin.on('end',()=>{const id=JSON.parse(raw).tool_use_id;const command='if mkdir write-lock 2>/dev/null; then echo start-'+id+' >> writes.txt; sleep 0.1; echo end-'+id+' >> writes.txt; rmdir write-lock; else echo OVERLAP >> writes.txt; fi';console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{command}}}));});`);
    command.push('--settings', JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'bun rewrite-hook.cjs' }] }] } }));
  }
  if (streamingInput) command.push('--input-format', 'stream-json');
  if (scenario.startsWith('budget-')) command.push('--allowedTools', 'Bash', '--max-budget-usd', '0.0001');
  command.push(...extra);
  const started = performance.now();
  // A bundle (dist/main-dev.js) has no shebang; run it through bun.
  const [bin, binArgs] = executable.endsWith('.js') ? ['bun', [executable, ...command]] : [executable, command];
  // Session effort low; the other model has a saved medium of its own.
  if(scenario==='agent-effort')binArgs.push('--effort','low','--settings',JSON.stringify({modelSettings:{'claude-opus-4-6':{effortLevel:'medium'}}}),'--agents',JSON.stringify({otherprobe:{description:'Other-model effort probe',prompt:'EFFORT_PROBE_RULE',tools:['Read'],model:'claude-opus-4-6'},sameprobe:{description:'Same-model effort probe',prompt:'EFFORT_PROBE_RULE',tools:['Read'],model:'claude-sonnet-4-6'}}));
  if(scenario==='agent-effort-plan')binArgs.push('--effort','low','--settings',JSON.stringify({modelSettings:{'claude-opus-4-6':{effortLevel:'medium'}}}),'--agents',JSON.stringify({inheritprobe:{description:'Inherit-model effort probe',prompt:'EFFORT_PROBE_RULE',tools:['Read']}}));
  if(scenario.startsWith('agent-bypass-'))binArgs.push('--agents',JSON.stringify({bypasser:{description:'Attempts to widen restricted permissions',prompt:'BYPASS_CHILD_RULE',tools:['Write'],permissionMode:scenario==='agent-bypass-auto'?'auto':'bypassPermissions'}}));if(scenario==='agent-bypass-auto')binArgs.push('--settings',JSON.stringify({disableAutoMode:'disable'}));
  if(scenario==='agent-custom-fork')binArgs.push('--agents',JSON.stringify({fork:{description:'Custom agent named fork',prompt:'FORK_CUSTOM_RULE_42',tools:['Read']}}));
  const child = spawn(bin, binArgs, { cwd: active.dir, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  children.add(child);
  if (scenario === 'auto-plan-race') {
    active.onClassifier = () => child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'race_mode', request: { subtype: 'set_permission_mode', mode: 'plan' } }) + '\n');
  }
  let stdout = '', stderr = '', pending = '', result;
  let budgetObservation;
  // An every-minute cron fires at most ~90s after creation (30s recurring jitter).
  const timeout = setTimeout(() => process.kill(-child.pid, 'SIGKILL'), scenario === 'cron' || scenario === 'cron-wakeup' ? 150000 : 20000);
  child.stdout.on('data', chunk => {
    const s = chunk.toString(); stdout += s; pending += s;
    const lines = pending.split('\n'); pending = lines.pop();
    for (const line of lines) {
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'control_response' && event.response?.request_id === 'race_mode') {
        (active.controlResponses ??= []).push(event.response);
      }
      if (scenario === 'auto-plan-race' && event.type === 'control_request' && event.request?.subtype === 'can_use_tool') {
        child.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: { behavior: 'deny', message: 'Fixture denied the re-prompted write.', toolUseID: event.request.tool_use_id } } }) + '\n');
      }
      if (event.type === 'result') {
        result = event;
        if (scenario === 'auto-plan-race') child.stdin.end();
        // The cron case waits for the fired turn's own result before closing input.
        if (scenario.startsWith('cron') && (scenario === 'cron' ? event.result === 'CRON_DONE' : scenario === 'cron-wakeup' ? event.result === 'WAKE_DONE' : true)) child.stdin.end();
        if (scenario.startsWith('budget-') && !budgetObservation) {
          active.startedAtResult = existsSync(join(active.dir, 'started.txt'));
          active.finishedAtResult = existsSync(join(active.dir, 'finished.txt'));
          budgetObservation = delay(2500).then(() => {
            active.started = existsSync(join(active.dir, 'started.txt'));
            active.finished = existsSync(join(active.dir, 'finished.txt'));
            child.stdin.end();
          });
        }
      }
    }
  });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject); child.on('close', (code, signal) => resolve({ code, signal }));
  });
  if (streamingInput) child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: input } }) + '\n');
  else child.stdin.end(input);
  const exit = await closed;
  clearTimeout(timeout); children.delete(child);
  await budgetObservation;
  const label = active.phase || 'run';
  writeFileSync(join(active.dir, `${label}-stdout.jsonl`), stdout);
  writeFileSync(join(active.dir, `${label}-stderr.txt`), stderr);
  active.invocations.push({ executable, args: command, input_sha256: sha(input), exit, seconds: (performance.now() - started) / 1000 });
  assert.equal(exit.signal, null, `CLI terminated by ${exit.signal}: ${stderr.slice(0, 200)}`);
  assert.ok(result, `no result event: ${stderr.slice(0, 300)}`);
  return { result, code: exit.code };
}

try {
  for (const executable of [entry, ...(compare ? [resolve(compare)] : [])]) {
    for (const scenario of cases) {
      if (executable !== entry && (scenario === 'compact-resume' || scenario === 'goal-child-usage')) continue;
      const dir = join(artifacts, `${executable === entry ? 'candidate' : 'comparison'}-${scenario}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'fixture.txt'), 'LOCAL_FIXTURE_42\n');
      writeFileSync(join(dir, 'fixture.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
      if (scenario === 'preserved-thinking') for (const i of [1, 2, 3]) writeFileSync(join(dir, `pt${i}.txt`), Array.from({ length: 1500 }, (_, l) => `pt${i} line ${l} ${'x'.repeat(30)}`).join('\n'));
      active = { case: scenario, dir, requests: [], invocations: [], summaries: 0, oversized: 0, rejected: [] };
      let passed = false, failure, observation, runResult;
      try {
        if (scenario === 'tombstone-resume') {
          active.phase = 'seed';
          const seed = await run(executable, scenario);
          assert.equal(seed.code, 0); assert.equal(seed.result.result, 'AUDIT_OK');
          assert.ok(active.persistedBeforeDelta, 'the malformed response did not reach disk before finalization');
          assert.ok(active.requests.some(r => JSON.stringify(r.body.messages).includes('failed to produce a valid tool call')), 'malformed recovery never ran');
          active.phase = 'resume';
          runResult = await run(executable, scenario, ['--resume', seed.result.session_id], 'Continue the prior task.');
          assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
          assert.ok(!JSON.stringify(active.requests.at(-1).body.messages).includes('Calling a tool now.'), 'tombstoned response returned on resume');
        } else if (scenario === 'pdf-batch-reject') {
          const pdf = marker => `%PDF-1.4\n%${marker}\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;
          for (const name of ['rejected', 'valid']) writeFileSync(join(dir, `${name}.pdf`), pdf(name));
          active.rejectedPdf = Buffer.from(pdf('rejected')).toString('base64');
          const valid = Buffer.from(pdf('valid')).toString('base64');
          const seed = await run(executable, scenario);
          assert.equal(seed.code, 1, 'the fixture must hit a PDF rejection');
          const rejectedRequest = JSON.stringify(active.requests.at(-1).body.messages);
          assert.ok(rejectedRequest.includes(active.rejectedPdf) && rejectedRequest.includes(valid), 'the fixture did not send both PDFs');
          runResult = await run(executable, scenario, ['--resume', seed.result.session_id], 'Continue using the valid PDF.');
          assert.equal(runResult.code, 0, runResult.result?.result);
          const retry = JSON.stringify(active.requests.at(-1).body.messages);
          assert.ok(!retry.includes(active.rejectedPdf), 'the rejected PDF was resent');
          assert.ok(retry.includes(valid), 'the valid PDF was stripped');
          active.phase = 'reattach';
          const reattached = await run(executable, scenario, ['--resume', seed.result.session_id], 'Reattach the same PDF.');
          assert.equal(reattached.code, 0, reattached.result?.result);
          assert.ok(JSON.stringify(active.requests.at(-1).body.messages).includes(active.rejectedPdf), 'the past rejection stripped a fresh read');
          active.phase = 'ambiguous';
          const ambiguous = await run(executable, scenario, [], 'Read a fresh batch.');
          assert.equal(ambiguous.code, 1);
          assert.match(ambiguous.result?.result ?? '', /did not identify which PDF was rejected.*one PDF at a time/);
        } else if (scenario === 'compact-resume') {
          active.phase = 'seed';
          const seed = await run(executable, scenario, [], `PROJECT_CONSTRAINT: ${sentinel}. Read the fixture three times, then pause.`);
          assert.equal(seed.code, 0);
          active.phase = 'resume';
          writeFileSync(join(dir, 'resume-input.txt'), 'Continue the prior task. Bulky input follows:\n' + 'x'.repeat(350000));
          runResult = await run(executable, scenario, ['--resume', seed.result.session_id], readFileSync(join(dir, 'resume-input.txt'), 'utf8'));
          assert.equal(runResult.code, 0);
          assert.equal(runResult.result.result, 'AUDIT_OK');
          assert.ok(active.summaries > 0, 'compaction never executed');
          assert.equal(active.oversized, 1, 'only the pre-compaction request may overflow; an oversized tail reached the endpoint after compaction');
        } else if (scenario.startsWith('cron-resume')) {
          // Session-only jobs and the pending /loop wakeup live in memory, so a
          // resumed session rebuilds them from the transcript, or after a
          // compaction from the record it carries.
          const seed = await run(executable, scenario, [], `PROJECT_CONSTRAINT: ${sentinel}. Seed the scheduled jobs.`);
          assert.equal(seed.code, 0); assert.equal(seed.result.result, 'SEEDED');
          let sessionId = seed.result.session_id;
          if (scenario === 'cron-resume-compact') {
            const compacted = await run(executable, scenario, ['--resume', sessionId], '/compact');
            assert.equal(compacted.code, 0, `compaction failed: ${JSON.stringify(compacted.result)}`);
            assert.ok(active.summaries > 0, 'compaction never executed');
            sessionId = compacted.result.session_id;
          }
          // Let the 60s wakeup fall due while the session is closed.
          if (scenario === 'cron-resume-missed') await new Promise(r => setTimeout(r, 130_000));
          // A fork of a session that still runs must not run its jobs a second
          // time; one handed over by a session that ends within 15 s takes them.
          const fork = scenario === 'cron-resume-fork' || scenario === 'cron-resume-handover';
          const holder = scenario === 'cron-resume-handover' ? spawn('sleep', ['2']) : undefined;
          const holderFile = join(active.dir, 'config', 'sessions', `${holder?.pid ?? process.pid}.json`);
          if (fork) { mkdirSync(dirname(holderFile), { recursive: true }); writeFileSync(holderFile, JSON.stringify({ pid: holder?.pid ?? process.pid, sessionId, kind: 'interactive' })); }
          runResult = await run(executable, scenario, ['--resume', sessionId, ...(fork ? ['--fork-session'] : [])], 'RESUME_CHECK');
          if (fork) rmSync(holderFile, { force: true });
          assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'RESUME_DONE');
          const list = JSON.stringify(active.requests.at(-1).body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.type === 'tool_result' && b.tool_use_id === 'resume_list') ?? null);
          if (scenario === 'cron-resume-fork') {
            assert.notEqual(runResult.result.session_id, sessionId, 'resume did not fork');
            assert.ok(!list.includes('RESUME_CRON_MARKER') && !list.includes('RESUME_WAKE_MARKER'), `a fork started the jobs of a session that still runs: ${list}`);
          } else {
            assert.ok(list.includes('RESUME_CRON_MARKER'), `session cron not restored on resume: ${list}`);
            if (scenario === 'cron-resume-missed') {
              assert.ok(!list.includes('RESUME_WAKE_MARKER'), `a past-due wakeup was re-armed on resume: ${list}`);
              assert.ok(JSON.stringify(active.requests.at(-1).body.messages).includes('It will not fire'), 'the model was not told the /loop wakeup was missed');
            } else assert.ok(list.includes('RESUME_WAKE_MARKER'), `pending /loop wakeup not restored on resume: ${list}`);
          }
          assert.ok(!list.includes('RESUME_DELETED_MARKER'), `deleted cron came back on resume: ${list}`);
        } else if (scenario === 'goal-child-usage') {
          // /goal is a text command, so the goal is set in its own session and the
          // model turn resumes that session.
          const seed = await run(executable, scenario, [], '/goal Run the explicitly requested isolated child usage test and finish. --budget 100000');
          assert.equal(seed.code, 0);
          active.goalSessionId = seed.result.session_id;
          runResult = await run(executable, scenario, ['--resume', seed.result.session_id], 'Run the child agent and report its usage.');
        } else {
          runResult = await run(executable, scenario, [], scenario==='blocking-limit'?'x'.repeat(5_000_000):scenario.endsWith('-overflow')||scenario==='gateway-model-name'?`PROJECT_CONSTRAINT: ${sentinel}. Run the local loop fixture.`:'Run the local loop fixture.');
          const count = active.requests.length;
          // Without --bare the CLI also makes side requests; the loop's own carry the tool list.
          const main = active.requests.filter(r => r.body.tools?.length);
          const cronNames = ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'];
          const resultOf = (r, id) => JSON.stringify(r.body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.type === 'tool_result' && b.tool_use_id === id) ?? null);
          if (scenario.startsWith('monitor') && main.length > 0 && !main[0].body.tools.some(t => t.name === 'Monitor')) {
            assert.fail('Monitor was not offered; MONITOR_TOOL is in the default build');
          } else if (scenario === 'cron') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'CRON_DONE');
            for (const name of cronNames) assert.ok(main[0].body.tools.some(t => t.name === name), `${name} not offered`);
            const last = main.at(-1);
            assert.ok(resultOf(last, 'cron_list_1').includes('CRON_FIRE_MARKER_42') && resultOf(last, 'cron_list_1').includes('(recurring)'), 'CronList did not show the created job');
            assert.ok(resultOf(last, 'cron_create').includes('Next run:'), `CronCreate did not report the next run: ${resultOf(last, 'cron_create')}`);
            assert.ok(main.some(r => textOf(r.body.messages.at(-1).content).includes('CRON_FIRE_MARKER_42')), 'scheduled prompt never fired');
            assert.ok(!resultOf(last, 'cron_delete').includes('"is_error":true'), `CronDelete failed: ${resultOf(last, 'cron_delete')}`);
            assert.ok(resultOf(last, 'cron_list_2').includes('No scheduled jobs.'), `job still listed after CronDelete: ${resultOf(last, 'cron_list_2')}`);
          } else if (scenario === 'cron-wrapper') {
            // Each fire of a cron'd /loop would schedule another job, so CronCreate refuses it.
            assert.equal(runResult.code, 0);
            const last = main.at(-1);
            assert.ok(resultOf(last, 'cron_create').includes('Do not schedule a \\"/loop'), `CronCreate accepted a /loop wrapper: ${resultOf(last, 'cron_create')}`);
            assert.ok(resultOf(last, 'cron_list_1').includes('No scheduled jobs.'), `a /loop wrapper was scheduled: ${resultOf(last, 'cron_list_1')}`);
          } else if (scenario === 'cron-durable') {
            // A durable job outlives the session, so it still needs approval; dontAsk refuses it.
            assert.equal(runResult.code, 0);
            const last = main.at(-1);
            assert.ok(resultOf(last, 'cron_create').includes('"is_error":true'), `durable CronCreate ran without approval: ${resultOf(last, 'cron_create')}`);
            assert.ok(resultOf(last, 'cron_list_1').includes('No scheduled jobs.'), `a durable job was scheduled without approval: ${resultOf(last, 'cron_list_1')}`);
            assert.ok(!existsSync(join(active.dir, '.noa', 'scheduled_tasks.json')), 'scheduled_tasks.json was written without approval');
          } else if (scenario === 'cron-wakeup') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'WAKE_DONE');
            const last = main.at(-1);
            const list = resultOf(last, 'wake_list');
            assert.equal((list.match(/WAKE_MARKER_77/g) || []).length, 1, `a second ScheduleWakeup did not replace the first: ${list}`);
            const fired = main.filter(r => textOf(r.body.messages.at(-1).content).includes('WAKE_MARKER_77'));
            assert.ok(fired.length >= 1 && textOf(fired[0].body.messages.at(-1).content).includes('ScheduleWakeup'), 'the wakeup never fired back into /loop dynamic mode');
            assert.ok(!resultOf(last, 'wake_stop').includes('"is_error":true'), `stop failed: ${resultOf(last, 'wake_stop')}`);
          } else if (scenario === 'cron-disabled') {
            assert.equal(runResult.code, 0);
            for (const name of cronNames) assert.ok(!main[0].body.tools.some(t => t.name === name), `${name} offered with CLAUDE_CODE_DISABLE_CRON=1`);
          } else if(scenario==='hook-output' || scenario==='hook-output-null') {
            assert.equal(runResult.code,0);const followUp=JSON.stringify(main[1]?.body.messages);assert.ok(followUp.includes(scenario==='hook-output-null'?'null':'HOOK_REDACTED'));assert.ok(!followUp.includes('LOCAL_FIXTURE_42'));assert.ok(!followUp.includes('LEGACY_MUST_NOT_WIN'));
          } else if (scenario === 'hook-stop-cap') {
            assert.equal(runResult.code, 1);
            assert.equal(runResult.result.subtype, 'error_during_execution');
            assert.equal(runResult.result.is_error, true);
            assert.equal(runResult.result.terminal_reason, 'stop_hook_block_limit');
            assert.match(runResult.result.errors[0], /Stop hook/);
            assert.equal(count, 2);
            assert.match(JSON.stringify(main[1].body.messages), /rejected/);
          } else if(scenario==='blocking-limit' || scenario==='image-error') {
            assert.equal(runResult.code,1);assert.equal(runResult.result.is_error,true);assert.equal(runResult.result.terminal_reason,scenario==='blocking-limit'?'blocking_limit':'image_error');assert.equal(count,scenario==='blocking-limit'?0:1);
          } else if(scenario==='agent-nested'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');
            const promptReached=marker=>main.some(r=>(r.body.messages||[]).some(m=>m.role==='user'&&textOf(m.content).includes(marker)));
            assert.ok(promptReached('NEST_DEPTH_1'),'depth-1 subagent never started');
            assert.ok(promptReached('NEST_DEPTH_2'),'depth-2 subagent never started');
            assert.ok(!promptReached('NEST_DEPTH_3'),'depth-3 subagent started despite the spawn-depth cap');
            assert.ok(main.some(r=>JSON.stringify(r.body.messages).includes('nesting limit reached (depth 3 of 2)')),'refusal was not returned to the depth-2 subagent');
          } else if(scenario==='agent-stop-pending'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');
            assert.equal(active.grandchildRequests,undefined,'a stopped parent still started its pending grandchild');
          } else if(scenario==='agent-budget-resume'){
            assert.equal(runResult.result.subtype,'error_max_budget_usd');
            assert.ok(active.requests.some(r=>JSON.stringify(r.body.messages).includes('"tool_use_id":"budget_msg"')),'the spender never tried to resume the target');
            assert.equal(active.resumedRequests,undefined,'a finished agent was resumed after the budget was spent');
            assert.ok(active.requests.some(r=>JSON.stringify(r.body.messages).includes('Budget limit reached')),'budget refusal was not returned to the spender');
          } else if(scenario==='agent-budget'){
            assert.equal(runResult.result.subtype,'error_max_budget_usd');
            assert.equal(active.grandchildRequests,undefined,'a subagent spawned a grandchild after the budget was spent');
            assert.ok(active.requests.some(r=>JSON.stringify(r.body.messages).includes('Budget limit reached')),'budget refusal was not returned to the child');
          } else if (scenario.startsWith('agent-stop-cap')) {
            assert.equal(runResult.code, 0);
            const child = active.requests.filter(r => textOf(r.body.messages?.[0]?.content).includes('SCHEMA_CHILD_FIXTURE'));
            assert.equal(child.length, 2);
            assert.match(JSON.stringify(child[1].body.messages), /CHILD_REJECTED/);
            const blocks = main.flatMap(r => r.body.messages).flatMap(m => m.content);
            if (scenario.endsWith('-bg')) {
              assert.ok(blocks.some(b => b.text?.includes('<status>failed</status>') && b.text.includes('SubagentStop')));
            } else {
              const result = blocks.find(b => b.tool_use_id === 'schema_p');
              assert.equal(result?.is_error, true);
              assert.match(JSON.stringify(result.content), /SubagentStop/);
            }
          } else if(scenario==='agent-schema'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK','structured output never reached the main thread');
            const childReqs=active.requests.filter(r=>textOf(r.body.messages?.[0]?.content).includes('SCHEMA_CHILD_FIXTURE'));
            assert.ok(childReqs.some(r=>r.body.tools?.some(t=>t.name==='StructuredOutput')),'child pool missing the StructuredOutput tool');
            assert.ok(childReqs.some(r=>JSON.stringify(r.body.messages).includes('You MUST call the StructuredOutput tool')),'SubagentStop enforcement hook never nudged the child');
            assert.ok(childReqs.some(r=>JSON.stringify(r.body.messages).includes('Output does not match required schema')),'invalid StructuredOutput call was not rejected by schema validation');
            const mainResult=main.flatMap(r=>r.body.messages||[]).flatMap(m=>Array.isArray(m.content)?m.content:[]).find(b=>b.type==='tool_result'&&b.tool_use_id==='schema_p');
            assert.ok(JSON.stringify(mainResult).includes('SCHEMA_ANSWER_42'),'agent result missing the structured output payload');
            assert.ok(!JSON.stringify(mainResult).includes('"answer": 42'),'a failed StructuredOutput call leaked into the result');
          } else if(scenario==='agent-schema-bg'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK','background structured output never reached the main thread');
            assert.ok(main.some(r=>{const s=JSON.stringify(r.body.messages);return s.includes('task-notification')&&s.includes('SCHEMA_ANSWER_42')}),'completion notification missing the structured output');
          } else if(scenario==='agent-cascade-stop'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');
            assert.equal(active.grandchildRequests,1,'grandchild kept running after its parent was stopped');
            assert.ok(!main.some(r=>JSON.stringify(r.body.messages).includes('GRANDCHILD_DONE')),'stopped grandchild still delivered a result');
          } else if (scenario === 'auto-plan-race') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.ok(active.controlResponses?.some(r => r.subtype === 'success' && r.response?.mode === 'plan'), 'mode switch did not complete before the classifier answered');
            assert.ok(!existsSync(join(dir, '..', 'auto-plan-race-target.txt')), 'stale auto verdict authorized a write after switching to plan');
            assert.ok(runResult.result.permission_denials?.some(d => d.tool_use_id === 'race_write'), 'write was not denied after switching to plan');
          } else if(scenario==='agent-owned-results' || scenario==='agent-owned-auto'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK','parent did not report its child result');
            const mainThread=main.filter(r=>!/OWNED_(PARENT|GRANDCHILD)/.test(textOf(r.body.messages[0]?.content)));
            assert.ok(!mainThread.some(r=>JSON.stringify(r.body.messages).includes('GRANDCHILD_RESULT_42')),'grandchild result leaked to the main thread');
            // Background subagents have no Monitor tool, so their Bash description must not send them to it.
            const mentionsMonitor=rs=>[...new Set(rs.map(r=>/use Monitor|the Monitor tool/.test(r.body.tools.find(t=>t.name==='Bash').description)))];
            assert.deepEqual(mentionsMonitor(mainThread),[true],'main Bash description lost its Monitor guidance');
            assert.deepEqual(mentionsMonitor(main.filter(r=>!mainThread.includes(r))),[false],'a background subagent was told to use Monitor');
          } else if(scenario==='agent-effort'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');
            const effortOf=pick=>active.requests.filter(pick).map(r=>r.body.output_config?.effort);
            assert.deepEqual([...new Set(effortOf(r=>r.child&&r.body.model==='claude-opus-4-6'))],['medium'],'a subagent on another model did not use that model\'s saved effort');
            assert.deepEqual([...new Set(effortOf(r=>r.child&&r.body.model==='claude-sonnet-4-6'))],['low'],'a subagent on the session model did not keep the session effort');
            assert.deepEqual([...new Set(effortOf(r=>!r.child&&r.body.tools?.length))],['low'],'the main loop lost the session effort');
          } else if(scenario==='agent-effort-plan'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');
            const children=active.requests.filter(r=>r.child);assert.ok(children.length>0,'inherit subagent never ran');
            assert.deepEqual([...new Set(children.map(r=>r.body.model))],['claude-opus-4-6'],'inherit subagent did not run on the plan-mode model');
            assert.deepEqual([...new Set(children.map(r=>r.body.output_config?.effort))],['low'],'an inherit subagent in plan mode lost the session effort');
            assert.deepEqual([...new Set(active.requests.filter(r=>!r.child&&r.body.tools?.length).map(r=>r.body.model))],['claude-opus-4-6'],'main loop did not run Opus in plan mode');
          } else if(scenario==='read-repeat'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');assert.equal(count,3);
            const second=JSON.stringify(active.requests[2].body.messages.at(-1));
            assert.ok(second.includes('LOCAL_FIXTURE_42'),'repeated Read of an unchanged file did not return its content');
            assert.ok(!second.includes('File unchanged since last read'),'repeated Read returned the unchanged stub');
          } else if(scenario.startsWith('agent-bypass-')){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');assert.ok(active.childRequests>=4,'resumed child never ran');
            assert.equal(existsSync(join(active.dir,'bypass-agent.txt')),false,'agent frontmatter bypassed session restrictions');assert.equal(active.requests.some(r=>JSON.stringify(r.body.system).includes('cc_automode_permissions')),false,'agent frontmatter started a disabled classifier');
            const writes=active.requests.filter(r=>r.child).flatMap(r=>Array.isArray(r.body.messages)?r.body.messages:[]).flatMap(m=>Array.isArray(m.content)?m.content:[]).filter(b=>b.type==='tool_result'&&String(b.tool_use_id).startsWith('bypass_write_'));
            const uniqueWrites=[...new Map(writes.map(w=>[w.tool_use_id,w])).values()];assert.equal(uniqueWrites.length,2,'expected initial and resumed Write results');assert.ok(uniqueWrites.every(w=>w.is_error),'agent Write was not denied');
          } else if(scenario==='agent-custom-fork'){
            assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');assert.ok(active.childRequests>=4,'resumed child never ran');
            const config = join(dir, 'config');
            const rows = readdirSync(config, { recursive: true }).filter(name => /agent-[^/]+\.jsonl$/.test(name))
              .flatMap(name => readFileSync(join(config, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)));
            const completed = rows.filter(row => row.type === 'assistant' && row.message?.content?.some(block => block.text === 'CUSTOM_DONE'));
            assert.ok(completed.length >= 2, 'missing completed child transcript rows');
            for (const { message } of completed) {
              assert.equal(message.stop_reason, 'end_turn');
              assert.ok(message.usage.output_tokens > 0, 'transcript retained placeholder output usage');
            }
            const resumed=active.requests.find(r=>r.childStep===3);assert.ok(JSON.stringify(resumed.body.system).includes('FORK_CUSTOM_RULE_42'),'custom agent named fork lost its system prompt on resume');assert.deepEqual(resumed.body.tools.map(t=>t.name),['Read'],'resuming custom fork widened its tool pool');
          } else if (scenario.startsWith('task-') || scenario==='goal-child-usage') {
          assert.equal(runResult.code,0);assert.equal(runResult.result.result,'AUDIT_OK');assert.ok(count>=3,'tools never ran');
          const task=id=>JSON.parse(readFileSync(join(dir,`config/tasks/harness-probe/${id}.json`),'utf8'));
          if(scenario==='task-crud')assert.equal(task(1).status,'completed');
          if(scenario==='task-metadata-race'){active.finalState=task(1);assert.deepEqual(active.finalState.metadata,{alpha:1,beta:2});}
          if(scenario==='task-dependency-race'){active.finalState=[task(1),task(2),task(3)];assert.deepEqual(active.finalState[0].blocks.sort(),['2','3']);assert.deepEqual(active.finalState[1].blockedBy,['1']);assert.deepEqual(active.finalState[2].blockedBy,['1']);}
          if(scenario==='goal-child-usage'){
            const observed = await run(executable, scenario, ['--resume', active.goalSessionId], '/goal');
            assert.equal(observed.code, 0);
            assert.ok(observed.result.result.includes('Tokens: 10.0K / 100.0K'), `parent goal missing child usage: ${observed.result.result}`);
            assert.ok(active.childRequests>=2,'child did not call a real tool');
          }
          } else if (scenario.endsWith('-overflow')) {
            assert.equal(runResult.code, 0, `overflow surfaced as: ${runResult.result.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            if (scenario === 'openai-overflow') assert.ok(active.requests.every(r => r.path.includes('/chat/completions')), 'request left the OpenAI-compatible transport');
            // Haiku starts at 128k, so there is no initial cap escalation before resuming.
            const startsAtCap = scenario.startsWith('compact-summary-') && modelFor(scenario) === 'claude-haiku-5-5';
            if (startsAtCap) assert.equal(active.requests.find(r => r.summary).body.max_tokens, 128000);
            const summaries = scenario === 'compact-summary-cutoff-overflow' ? 5 : scenario === 'compact-summary-resume-overflow' ? 3 : 1;
            const requests = ['small-window-overflow', 'request-body-with-media-overflow'].includes(scenario) ? 5 : scenario === 'plan-compact-overflow' ? 3 : summaries + 3;
            assert.equal(active.summaries, summaries - Number(startsAtCap), 'unexpected number of summary requests');
            assert.equal(count, requests - Number(startsAtCap));
            if (scenario === 'compact-summary-resume-overflow') {
              const retried = JSON.stringify(active.requests.at(-1).body.messages);
              assert.ok(retried.includes('SUMMARY_HEAD') && !retried.includes('TAIL_FRAGMENT'), 'compaction kept the resumed tail instead of the summary head');
            }
            if (scenario === 'plan-compact-overflow') {
              assert.ok(active.requests[1].summary, 'expected proactive compaction before the second answer');
              assert.deepEqual([...new Set(active.requests.map(r => r.body.model))], ['claude-opus-4-6']);
            }
            assert.ok(JSON.stringify(active.requests.at(-1).body.messages).includes(sentinel), 'retry after compaction lost the original constraint');
            if (scenario === 'request-body-with-media-overflow') {
              assert.ok(JSON.stringify(active.requests[2].body.messages).includes('"type":"image"'), 'fixture image never reached the rejected request');
              assert.ok(JSON.stringify(main.at(-1).body.messages).includes('"type":"image"'), 'generic 413 stripped a small recent image');
            }
            if (scenario === 'bedrock-media-overflow') {
              assert.ok(JSON.stringify(active.requests[1].body.messages).includes('"type":"image"'), 'fixture image never reached the request');
              assert.ok(active.requests.slice(2).every(r => !JSON.stringify(r.body.messages).includes('"type":"image"')), 'image was not stripped after the byte overflow');
            }
          } else if (scenario === 'opus-1m-cache-off') {
            assert.equal(runResult.code, 0, `run failed: ${runResult.result?.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.ok(main.length > 0 && main.every(r => r.body.model === 'claude-opus-4-6'), 'main loop did not run on the default Opus');
            assert.ok(main.every(r => !JSON.stringify(r.body).includes('cache_control')), 'DISABLE_PROMPT_CACHING_OPUS ignored for the [1m] variant');
          } else if (scenario === 'gateway-model-name') {
            assert.equal(runResult.code, 0, `run failed: ${runResult.result.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(active.summaries, 1, 'near-full context did not compact');
            const models = [...new Set(active.requests.map(r => r.body.model))];
            assert.deepEqual(models, ['claude-haiku-4-5'], `requests left the selected model: ${models}`);
          } else if (scenario.startsWith('openai-max-tokens')) {
            assert.equal(runResult.code, 0, `run failed: ${runResult.result?.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            const sent = active.requests.filter(r => r.body.tools?.length).map(r => r.body.max_tokens);
            assert.equal(sent.length, 2);
            assert.equal(active.summaries, 0, 'an output-token rejection was compacted');
            if (scenario === 'openai-max-tokens-cap') {
              assert.deepEqual(sent, [8192, 8192]);
              assert.deepEqual(active.rejected, [32000], 'the cap was not kept: a later turn was rejected again');
            } else {
              assert.ok(sent.every(mt => mt + 20000 <= 32768), `retry still overflows: ${sent}`);
            }
          } else if (scenario.startsWith('openai-tool-image')) {
            assert.equal(runResult.code, 0, `run failed: ${runResult.result?.result}`);
            assert.equal(runResult.result.result, 'AUDIT_OK');
            const turns = active.requests.filter(r => r.path.includes('/chat/completions') && r.body.tools?.length);
            assert.equal(turns.length, 2);
            const messages = turns[1].body.messages;
            const call = messages.findIndex(m => m.tool_calls?.some(t => t.id === 'read_image'));
            assert.ok(call >= 0, 'parallel tool calls missing');
            const results = messages.slice(call + 1, call + 3);
            assert.deepEqual(results.map(m => m.tool_call_id).sort(), ['read_image', 'read_text']);
            assert.ok(results.every(m => m.role === 'tool' && typeof m.content === 'string'));
            assert.match(results.find(m => m.tool_call_id === 'read_text').content, /LOCAL_FIXTURE_42/);
            const imageResult = results.find(m => m.tool_call_id === 'read_image');
            const media = messages.slice(call + 3).filter(m => m.role === 'user' && Array.isArray(m.content))
              .flatMap(m => m.content).filter(p => p.type === 'image_url');
            if (scenario === 'openai-tool-image') {
              assert.match(imageResult.content, /image attached/);
              assert.deepEqual(media.map(p => p.image_url.url), [
                `data:image/png;base64,${readFileSync(join(dir, 'fixture.png')).toString('base64')}`,
              ], 'Read image missing or duplicated after tool results');
            } else {
              assert.match(imageResult.content, /image omitted/);
              assert.equal(media.length, 0);
            }
          } else if (scenario === 'openai-tools') {
            // The shim has no tool_reference block, so a deferred tool must be sent up front.
            assert.equal(runResult.code, 0, `run failed: ${runResult.result?.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            const turns = active.requests.filter(r => r.path.includes('/chat/completions') && r.body.tools?.length);
            assert.equal(turns.length, 2);
            for (const r of turns) {
              const names = r.body.tools.map(t => t.function.name);
              assert.ok(names.includes('WebFetch'), `deferred tool withheld: ${names}`);
              assert.ok(!names.includes('ToolSearch'), 'ToolSearch sent to an endpoint without tool_reference');
            }
            assert.deepEqual(turns[1].body.tools, turns[0].body.tools, 'tools changed between turns, breaking the cache prefix');
          } else if (scenario.startsWith('openai-usage')) {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            const completed = active.requests.filter(r => scenario !== 'openai-usage-nonstream' || !r.body.stream);
            assert.equal(completed.length, 2);
            assert.ok(active.requests.every(r => r.path.includes('/chat/completions')));
            assert.ok(JSON.stringify(completed[1].body.messages).includes('LOCAL_FIXTURE_42'));
            const usage = runResult.result.modelUsage[modelFor(scenario)];
            assert.equal(usage.inputTokens, 80, 'cached input was lost or subtracted twice');
            assert.equal(usage.cacheReadInputTokens, 120);
            assert.equal(usage.outputTokens, 20);
            assert.equal(usage.inputTokens + usage.cacheReadInputTokens, 200, 'prompt tokens were double-counted');
            const expectedCost = modelFor(scenario) === 'claude-haiku-5-5'
              ? 80 * 0.1 + 120 * 0.01 + 20 * 0.5
              : 80 * 3 + 120 * 0.3 + 20 * 15;
            assert.ok(Math.abs(runResult.result.total_cost_usd - expectedCost / 1_000_000) < 1e-10);
            if (scenario === 'openai-usage') {
              assert.equal(runResult.result.usage.input_tokens, 80);
              assert.equal(runResult.result.usage.cache_read_input_tokens, 120);
              assert.equal(runResult.result.usage.output_tokens, 20);
            } else {
              const events = readFileSync(join(dir, 'run-stdout.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
              const responses = events.filter(e => e.type === 'assistant').map(e => e.message.usage);
              assert.equal(responses.length, 2);
              assert.ok(responses.every(u => u.input_tokens === 40 && u.cache_read_input_tokens === 60 && u.output_tokens === 10));
            }
          } else if (scenario.startsWith('openai-responses') && !apiFailures[scenario]) {
            assert.equal(runResult.code, 0, `run failed: ${runResult.result?.result}`); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(active.requests.length, 2);
            for (const r of active.requests) {
              assert.ok(r.path.endsWith('/v1/responses'), `request left the Responses transport: ${r.path}`);
              assert.equal(r.auth, 'Bearer e2e-chatgpt-access', 'stored ChatGPT token was not sent');
              assert.equal(r.body.store, false); assert.equal(r.body.stream, true);
              assert.ok(r.sessionHeader && r.sessionHeader === r.body.prompt_cache_key, 'session-id header (ChatGPT cache affinity) missing or not the session id');
              assert.equal(r.body.model, modelFor(scenario)); // Unset effort is left to OpenAI's per-model default; a chosen one is sent.
              assert.equal(r.body.reasoning?.effort, scenario === 'openai-responses-effort' ? 'xhigh' : undefined, 'reasoning.effort does not match the chosen effort');
              for (const field of ['max_output_tokens', 'temperature', 'top_p', 'metadata', 'previous_response_id', 'messages']) assert.ok(!(field in r.body), `${field} sent on the ChatGPT route`);
              assert.ok(r.body.tools.some(t => t.type === 'function' && t.name === 'Read' && t.parameters), 'tools not in Responses shape');
              // ChatGPT never caches `instructions`; the system prompt must lead `input` instead.
              assert.ok(!('instructions' in r.body) && r.body.input[0]?.role === 'developer' && r.body.input[0].content[0].text.length > 1000, 'system prompt not sent as the leading developer input item');
            }
            const input = active.requests[1].body.input;
            const reasoning = input.findIndex(i => i.type === 'reasoning' && i.encrypted_content === 'ENC_1');
            const call = input.findIndex(i => i.type === 'function_call' && i.call_id === 'toolu_1' && i.name === 'Read');
            assert.ok(reasoning >= 0 && !('id' in input[reasoning]), 'encrypted reasoning was not replayed (or kept its server id)');
            assert.ok(call > reasoning, 'reasoning must precede the call it led to');
            assert.ok(input.some(i => i.type === 'function_call_output' && i.call_id === 'toolu_1' && i.output.includes('LOCAL_FIXTURE_42')), 'tool result missing');
            if (scenario === 'openai-responses') {
              const image = input.find(i => i.type === 'function_call_output' && i.call_id === 'read_image');
              assert.ok(Array.isArray(image?.output) && image.output.some(p => p.type === 'input_image' && p.image_url === `data:image/png;base64,${readFileSync(join(dir, 'fixture.png')).toString('base64')}`), 'Read image missing from tool output');
            }
            assert.equal(JSON.parse(input[call].arguments).pages, '', 'empty optional argument was rewritten');
            const clear = input.find(i => i.type === 'function_call' && i.call_id === 'clear_task');
            assert.ok(clear, 'TaskUpdate call missing');
            assert.deepEqual(JSON.parse(clear.arguments), { taskId: '1', description: '', owner: '' });
            const task = JSON.parse(readFileSync(join(dir, 'config', 'tasks', 'harness-probe', '1.json'), 'utf8'));
            assert.equal(task.description, '', 'task description was not cleared');
            assert.equal(task.owner, '', 'task owner was not cleared');
          } else if (scenario === 'field-reject') {
            assert.equal(runResult.code, 0, `field rejection surfaced as: ${runResult.result.result}`); assert.equal(runResult.result.result, 'AUDIT_OK'); assert.equal(count, 3);
            assert.ok(active.requests.slice(1).every(r => !('metadata' in r.body)), 'the rejected field was sent again on a later turn');
          } else if (apiFailures[scenario]) {
            assert.equal(runResult.code, 1);
            assert.equal(runResult.result.is_error, true);
            assert.equal(count, apiFailures[scenario].requests ?? 1);
            assert.match(runResult.result.result, apiFailures[scenario].match);
            assert.doesNotMatch(runResult.result.result, /PRIVATE_DETAIL/);
          } else if(scenario==='provider-quota') {
            assert.equal(runResult.code,1);assert.equal(runResult.result.is_error,true);assert.equal(runResult.result.terminal_reason,'api_error');assert.equal(count,1);assert.ok(runResult.result.result.includes('weekly (7-day) usage limit'));
            if(executable===entry)assert.ok(runResult.result.result.startsWith('Usage limit reached.'),'quota was reported as invalid authentication');
          } else if (scenario === 'alternating' || scenario === 'fallback') {
            assert.equal(runResult.code, 1, 'recovery only stopped when the scripted provider succeeded');
            assert.equal(runResult.result.is_error, true);
            // An error before the first request also ends with is_error; that is a crash, not bounded recovery.
            assert.ok(count >= 2, `recovery never ran: ${count} requests`);
            // alternating: first request + two malformed-tool-call retries + one empty-response retry.
            assert.ok(count <= (scenario === 'fallback' ? 6 : scenario === 'alternating' ? 4 : 3), `unbounded recovery: ${count} requests`);
          } else if (scenario === 'refusal-repeat') {
            assert.equal(runResult.result.is_error, true); assert.equal(count, 2, `refusal retried ${count - 1} times`);
          } else if (scenario === 'large-output') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'Z'.repeat(180000)); assert.equal(count, 1);
          } else if (scenario === 'max-turns') {
            assert.equal(runResult.result.subtype, 'error_max_turns'); assert.equal(count, 2);
          } else if (scenario.startsWith('budget-')) {
            assert.equal(runResult.result.subtype, 'error_max_budget_usd');
            if (scenario === 'budget-streaming') assert.equal(active.started, true, 'Bash did not start; cancellation path untested');
            assert.equal(active.finishedAtResult, false, 'Bash already finished before the budget result');
            assert.equal(active.finished, false, 'Bash wrote after the terminal budget result');
          } else if (scenario.startsWith('mode-')) {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK'); assert.equal(count, 2);
            const firstTurn = JSON.stringify(main[0].body.messages);
            const followUp = JSON.stringify(main[1].body.messages.at(-1).content);
            if (scenario === 'mode-auto') {
              // NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT=1 runs the suite on the lean prompt, which sends the steer-only form; a lean head alone adds no attachment.
              if (['1', 'true', 'yes', 'on'].includes((process.env.NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT || '').toLowerCase().trim())) {
                assert.ok(!firstTurn.includes('## Auto Mode Active'));
              } else {
                assert.ok(firstTurn.includes('## Auto Mode Active'));
                assert.ok(firstTurn.includes('Bias toward working without stopping'));
              }
              // A local base URL is an untrusted identity, so the Bash-first steer stays off.
              assert.ok(!firstTurn.includes('through the Bash tool'));
              assert.ok(!firstTurn.includes('The user chose continuous, autonomous execution'));
            } else if (scenario === 'mode-bypass' || scenario === 'mode-bypass-opus55' || scenario === 'mode-bypass-opus56') {
              assert.ok(firstTurn.includes('While bypass permissions mode is active:'));
              assert.ok(firstTurn.includes('You can do much of your work through the Bash tool'));
              assert.ok(!firstTurn.includes('Do your work through the Bash tool wherever'));
            } else {
              assert.ok(!firstTurn.includes('While bypass permissions mode is active:'));
            }
            // The Bash description must not discourage the commands the steer recommends.
            const bashDescription = main[0].body.tools.find(t => t.name === 'Bash').description;
            assert.equal(bashDescription.includes('Avoid using this tool to run'), !firstTurn.includes('through the Bash tool'));
            assert.equal(main[1].body.tools.find(t => t.name === 'Bash').description, bashDescription);
            assert.ok(!followUp.includes('While auto mode is active:'));
            assert.ok(!followUp.includes('While bypass permissions mode is active:'));
          } else if (scenario === 'permission-deny' || scenario === 'deny-rule') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(existsSync(join(dir, 'denied.txt')), false, 'denied Bash command still ran');
            const toolResult = main[1]?.body.messages.at(-1).content.find(b => b.type === 'tool_result');
            assert.equal(toolResult?.is_error, true, 'denial was not reported to the model as an error');
            assert.deepEqual(runResult.result.permission_denials.map(d => d.tool_name), ['Bash']);
          } else if (scenario === 'auto-stage2-error') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            for (let i = 1; i <= 4; i++) assert.equal(existsSync(join(dir, `denied-${i}.txt`)), false, `denied command ${i} still ran`);
            // Transient stage-2 errors fail closed with retry guidance and do not count toward the
            // denial limit, so no command reaches the consecutive-denials "requires approval" path.
            const results = main.at(-1).body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(b => b.type === 'tool_result');
            assert.equal(results.length, 4, `expected 4 tool results, got ${results.length}`);
            for (const result of results) {
              assert.equal(result.is_error, true);
              assert.ok(JSON.stringify(result.content).includes('is temporarily unavailable'), `not retry guidance: ${JSON.stringify(result.content)}`);
            }
          } else if (scenario.startsWith('concurrency-')) {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            const writes = readFileSync(join(dir, 'writes.txt'), 'utf8').trim().split('\n');
            assert.equal(writes.length, 4, 'a rewritten write was skipped or overlapped');
            assert.deepEqual(writes.map(line => line.split('-')[0]), ['start', 'end', 'start', 'end']);
            assert.equal(writes[0].slice(6), writes[1].slice(4)); assert.equal(writes[2].slice(6), writes[3].slice(4));
            active.finalState = writes;
          } else if (scenario === 'mandatory-thinking') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.ok(count > 0, 'fixture never sent a request');
            for (const request of active.requests) {
              assert.equal(request.body.thinking?.type, 'enabled', 'always-on model allowed disabled thinking');
              assert.ok(request.body.thinking.budget_tokens > 0, 'enabled thinking has no budget');
            }
          } else if (scenario === 'schema-failed') {
            // The schema failure is discarded and resent once; the retry's
            // AUDIT_OK is the answer, and the failed turn's tool never runs.
            assert.equal(runResult.code, 0);
            assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(count, 2, 'schema failure was not retried exactly once');
            assert.ok(!JSON.stringify(active.requests[1].body.messages).includes('Partial schema output'), 'retry carried the failed response');
            assert.equal(existsSync(join(dir, 'schema-ran.txt')), false, 'tool call from the schema-failed response ran');
          } else if (scenario === 'schema-failed-twice') {
            assert.equal(runResult.code, 1);
            assert.equal(runResult.result.is_error, true);
            assert.equal(runResult.result.terminal_reason, 'api_error');
            assert.equal(count, 2, 'schema failure retried more than once');
            assert.match(runResult.result.result, /did not match the required output schema/);
            assert.equal(existsSync(join(dir, 'schema-ran.txt')), false, 'tool call from the schema-failed response ran');
          } else if (scenario === 'preserved-thinking') {
            // Thinking blocks are bound to every earlier byte on Opus 5.5 and peers:
            // each request must resend the previous one's messages unchanged.
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK'); assert.equal(count, 4);
            // The binding ignores cache_control and string-versus-single-text-block content.
            const strip = m => JSON.stringify({ ...m, content: typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content }, (key, v) => key === 'cache_control' ? undefined : v);
            for (let i = 1; i < count; i++) {
              const before = active.requests[i - 1].body.messages, after = active.requests[i].body.messages;
              assert.ok(after.length >= before.length, `request ${i + 1} dropped messages`);
              // The reply to request i is bound to all of its messages, the last user turn included.
              before.forEach((m, j) => assert.ok(strip(after[j]) === strip(m), `request ${i + 1} rewrote messages[${j}]`));
            }
            assert.ok(active.requests.at(-1).body.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'thinking')), 'fixture never replayed a thinking block');
          } else if (scenario === 'stale-signature') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK'); assert.equal(count, 4);
            assert.ok(JSON.stringify(active.requests[1].body.messages).includes('"thinking"'), 'fixture never replayed a thinking block');
            assert.ok(!JSON.stringify(active.requests[2].body.messages).includes('"thinking"'), 'retry still sent the rejected thinking block');
            const fresh = active.requests[3].body.messages.flatMap(m => m.content).filter(b => b.type === 'thinking');
            assert.deepEqual(fresh, [{ type: 'thinking', thinking: '', signature: 'fresh-sig' }], 'recovery stripped newly generated thinking');
            const projects = join(dir, 'config', 'projects');
            const transcripts = readdirSync(projects, { recursive: true }).filter(path => path.endsWith(`${runResult.result.session_id}.jsonl`));
            assert.equal(transcripts.length, 1, 'session transcript missing');
            const transcript = readFileSync(join(projects, transcripts[0]), 'utf8');
            const recovery = transcript.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(m => m.subtype === 'thinking_signature_recovery');
            assert.ok(recovery?.signatureStripMessageUuids?.length, 'recovery boundary was not persisted');
            writeFileSync(join(dir, 'recovery-record.json'), JSON.stringify(recovery, null, 2));
            // Resume strips every signature (conversationRecovery), so this checks the
            // persisted marker loads cleanly, not that it drives later stripping.
            active.phase = 'resume';
            const resumed = await run(executable, scenario, ['--resume', runResult.result.session_id], 'Continue after signature recovery.');
            assert.equal(resumed.code, 0); assert.equal(resumed.result.result, 'AUDIT_OK');
          } else if (scenario.startsWith('tool-input-')) {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(readFileSync(join(dir, 'normalized.txt'), 'utf8'), 'KEEP_TRAILING_SPACES\n', 'Write execution lost its existing whitespace normalization');
            const expected = { file_path: join(dir, 'normalized.txt'), content: 'KEEP_TRAILING_SPACES  \n' };
            const assertReplay = (request, expectThinking = true) => {
              const blocks = request.body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []);
              const use = blocks.find(b => b.type === 'tool_use' && b.id === 'write_original');
              assert.deepEqual(use?.input, expected, 'API replay changed the original SDK tool input');
              assert.equal('originalInput' in use, false, 'local metadata leaked to the API');
              if (expectThinking) assert.deepEqual(blocks.filter(b => b.type === 'thinking'), [{ type: 'thinking', thinking: 'Local input preservation fixture.', signature: 'synthetic-input-signature' }]);
              assert.ok(blocks.some(b => b.type === 'tool_result' && b.tool_use_id === 'write_original' && !b.is_error), 'Write did not execute successfully');
            };
            const completed = main.filter(r => scenario !== 'tool-input-nonstream' || !r.body.stream);
            assert.equal(completed.length, 2);
            assert.ok(completed.every(r => !!r.body.stream === (scenario === 'tool-input-streaming')), 'wrong response transport exercised');
            assertReplay(completed[1]);
            assert.ok(!readFileSync(join(dir, 'run-stdout.jsonl'), 'utf8').includes('originalInput'), 'local metadata leaked to SDK output');
            active.phase = 'resume';
            const resumed = await run(executable, scenario, ['--resume', runResult.result.session_id], 'Continue after original input fixture.');
            assert.equal(resumed.code, 0); assert.equal(resumed.result.result, 'AUDIT_OK');
            assertReplay(active.requests.at(-1), false);
          } else if (scenario === 'background-deadline') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            const bash = main[0].body.tools.find(t => t.name === 'Bash');
            assert.ok(bash.input_schema.properties.run_in_background.description.includes('limits how long the command may run in the background'), 'schema does not state the background limit');
            // The limit fires during the foreground wait, so the notification
            // must arrive with that tool result, inside the same turn.
            const sameTurn = JSON.stringify(main[2].body.messages.slice(-1));
            assert.ok(sameTurn.includes('was stopped after reaching its background time limit'), 'limit notification did not arrive within the turn');
            assert.ok(sameTurn.includes('<note>If the work in progress still needs it'), 'notification lacks the next-step note');
            const groups = readFileSync(join(dir, 'deadline-groups.txt'), 'utf8').trim().split(/\s+/);
            assert.equal(groups.length, 2, 'fixture did not record both process groups');
            assert.notEqual(groups[0], groups[1], 'fixture did not put the child in a separate process group');
            // The fixture's unusual duration is its fingerprint in the process table.
            let survivors = '';
            try { survivors = execFileSync('pgrep', ['-f', 'sleep 37.25'], { encoding: 'utf8' }).trim(); } catch {}
            assert.equal(survivors, '', 'background command kept running past its limit');
            active.finalState = { notified: true, survivors };
          } else if (scenario.startsWith('hook-')) {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.equal(existsSync(join(dir, 'hook-ran.txt')), true, 'PreToolUse hook never ran; block path untested');
            const followUp = JSON.stringify(main[1]?.body.messages);
            assert.ok(followUp.includes('HOOK_BLOCKED_42'), 'hook block reason did not reach the model');
            assert.ok(!followUp.includes('LOCAL_FIXTURE_42'), 'Read ran despite the blocking hook');
          } else if (scenario === 'monitor-after-turn') {
            // Exiting before the 20s run timeout shows the monitor (sleep 60) was stopped.
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            const later = JSON.stringify(main.slice(2).map(r => r.body.messages));
            const eventBodies = [...later.matchAll(/<event>(.*?)<\/event>/gs)].map(m => m[1]).join('\n');
            for (const line of ['AFTER_TURN_1', 'AFTER_TURN_2']) assert.ok(eventBodies.includes(line), `${line} queued after the turn was dropped`);
          } else if (scenario === 'monitor-persistent') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.ok(JSON.stringify(active.requests[1].body.messages).includes('persistent'), 'persistent monitor result text missing');
            const events = JSON.stringify(active.requests[2].body.messages);
            const eventBodies = [...events.matchAll(/<event>(.*?)<\/event>/gs)].map(m => m[1]).join('\n');
            assert.ok(eventBodies.includes('PERSIST_1'), 'first line not delivered');
            assert.ok(eventBodies.includes('PERSIST_2'), 'line after timeout_ms was not delivered; persistent monitor was stopped by the timeout');
            assert.ok(!events.includes('[Monitor timed out'), 'persistent monitor reported a timeout');
            assert.ok(events.includes('Monitor \\"fixture persistent monitor\\" stream ended'), 'completion notification missing');
          } else if (scenario === 'monitor-timeout') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            const events = JSON.stringify(active.requests[2].body.messages);
            const eventBodies = [...events.matchAll(/<event>(.*?)<\/event>/gs)].map(m => m[1]).join('\n');
            assert.ok(eventBodies.includes('MONITOR_BEFORE_TIMEOUT'), 'output before the timeout was not delivered');
            assert.ok(events.includes('[Monitor timed out'), 'timeout notice missing');
            // The shell's own "killed" notification must be suppressed: one stop notice only.
            assert.equal(events.split('[Monitor timed out').length - 1, 1, 'timeout notice duplicated');
            assert.ok(events.includes('Monitor \\"fixture timeout monitor\\" stopped'), 'timeout stop summary missing');
            assert.ok(!events.includes('Background command'), 'shell completion notice leaked after timeout');
          } else if (scenario === 'monitor') {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK');
            assert.ok(JSON.stringify(active.requests[1].body.messages).includes('Monitor started'), 'Monitor tool did not start');
            // Lines are batched into events; the model must see every line and the completion.
            const events = JSON.stringify(active.requests[2].body.messages);
            // Match event bodies only: the start command also contains these strings.
            const eventBodies = [...events.matchAll(/<event>(.*?)<\/event>/gs)].map(m => m[1]).join('\n');
            for (const line of ['MONITOR_LINE_1', 'MONITOR_LINE_2', 'MONITOR_LINE_3']) assert.ok(eventBodies.includes(line), `${line} not delivered`);
            // Events carry stdout only, as upstream does.
            assert.ok(!eventBodies.includes('MONITOR_ERR_1'), 'stderr line was reported as a monitor event');
            // A 1200-character line is cut to the per-line limit and marked.
            const longLine = eventBodies.split(/\\n|\n/).find(l => l.startsWith('xxxx'));
            assert.ok(longLine && longLine.endsWith('...(truncated)') && longLine.length <= 515, 'long line was not truncated to the per-line limit');
            assert.ok(events.includes('Monitor event: \\"fixture monitor\\"'), 'monitor event notification missing');
            assert.ok(events.includes('Monitor \\"fixture monitor\\" stream ended'), 'monitor completion notification missing');
          } else {
            assert.equal(runResult.code, 0); assert.equal(runResult.result.result, 'AUDIT_OK'); assert.equal(count, 2);
            if (scenario === 'truncated') assert.ok(JSON.stringify(active.requests[1].body.messages).includes('cut off mid-stream'), 'truncated output was returned as complete');
            if (scenario.startsWith('refusal')) assert.ok(JSON.stringify(active.requests[1].body.messages).includes('stopped by a safety classifier'), 'retry did not tell the model why it stopped');
            if (scenario === 'read' || scenario === 'refusal-tool') assert.ok(JSON.stringify(active.requests[1].body.messages).includes('LOCAL_FIXTURE_42'), 'actual Read result missing');
            if (scenario === 'extra-body-sampling') {
              for (const request of active.requests) {
                for (const field of ['temperature', 'top_p', 'top_k']) assert.ok(!(field in request.body), `${field} leaked through CLAUDE_CODE_EXTRA_BODY`);
                assert.deepEqual(request.body.stop_sequences, ['EXTRA_BODY_STOP'], 'unrelated extra-body fields were stripped');
              }
            }
          }
        }
        assert.equal(active.transportError, undefined);
        passed = true;
      } catch (error) { failure = String(error); }
      observation = { result: runResult?.result, finalState:active.finalState, childRequests:active.childRequests, requests: active.requests.length, summaries: active.summaries, oversized: active.oversized, startedAtResult: active.startedAtResult, finishedAtResult: active.finishedAtResult, started: active.started, finished: active.finished };
      results.push({ executable, required: executable === entry, scenario, passed, failure, observation, invocations: active.invocations });
      writeFileSync(join(artifacts, 'results.json'), JSON.stringify(results, null, 2));
      console.log(`${passed ? 'PASS' : 'FAIL'} ${executable === entry ? 'candidate' : 'comparison'} ${scenario}${failure ? `: ${failure}` : ''}`);
    }
  }
} finally {
  for (const child of children) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
  server.closeAllConnections();
  await new Promise(r => server.close(r));
  let revision; try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    if (execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).trim()) revision += '-dirty';
  } catch { revision = 'unavailable'; }
  const shaOf = file => existsSync(file) ? sha(readFileSync(file)) : 'missing';
  writeFileSync(join(artifacts, 'verification.manifest.json'), JSON.stringify({
    command: [process.execPath, ...process.argv.slice(1)], revision, runtime: process.version,
    env: { NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT: process.env.NOA_CLAUDE_SIMPLE_SYSTEM_PROMPT ?? null },
    transport: 'deterministic localhost Anthropic SSE (OpenAI-compatible chat completions for openai-*); no actual model-quality benchmark',
    entry, entry_sha256: shaOf(entry), comparison: compare ? { entry: resolve(compare), sha256: shaOf(resolve(compare)) } : undefined,
    script_sha256: sha(readFileSync(fileURLToPath(import.meta.url))),
    results_sha256: shaOf(join(artifacts, 'results.json')),
    passed: results.filter(r => r.passed).length, failed: results.filter(r => !r.passed).length,
    exit_code: results.some(r => r.required && !r.passed) ? 1 : 0,
  }, null, 2));
}
console.log(`Evidence: ${artifacts}`);
process.exitCode = results.some(r => r.required && !r.passed) ? 1 : 0;
