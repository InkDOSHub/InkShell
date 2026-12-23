// EXEC-SELF: a stand-in for the API, run by bun inside the guest, so Claude Code needs no login and no network.
// The first answer asks for one Bash call with /root/s/cmd.txt; what that call printed is saved in /root/result.txt.
const fs = require('fs');
const command = fs.readFileSync('/root/s/cmd.txt', 'utf8');

function events(body) {
  // (the tool's result is not always in the last message)
  const results = (body.messages || [])
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .filter((c) => c.type === 'tool_result');
  const answered = results.length > 0;
  if (answered) fs.writeFileSync('/root/result.txt', JSON.stringify(results[0]));
  const callTool = !answered && (body.tools || []).some((t) => t.name === 'Bash');
  const block = callTool ? { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} } : { type: 'text', text: '' };
  const delta = callTool
    ? { type: 'input_json_delta', partial_json: JSON.stringify({ command, description: 'test' }) }
    : { type: 'text_delta', text: 'end' };
  const usage = { input_tokens: 1, output_tokens: 1 };
  const message = {
    id: 'msg_' + Date.now(),
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: [],
    stop_reason: null,
    usage,
  };
  return [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: callTool ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
}

Bun.serve({
  port: 8099,
  idleTimeout: 120,
  async fetch(req) {
    const body = await req.json().catch(() => ({}));
    if (!new URL(req.url).pathname.endsWith('/messages')) return Response.json({ input_tokens: 1 });
    const text = events(body)
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join('');
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  },
});
console.log('mock up');
