// Fixed Node entry for the staged SDK. The model never gets the channel framing,
// the admission or any native file/process tool. All variable data travels on stdin.
export const piEntry = String.raw`
import { createInterface } from 'node:readline';
import { isDeepStrictEqual } from 'node:util';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from './index.js';

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
function requireVerified(value) { if (!value) throw new Error('Unverified Pi session'); }
async function read() {
  const line = await lines.next();
  requireVerified(!line.done);
  return JSON.parse(line.value);
}
const { endpoint, modelId, specs } = await read();
const cwd = process.cwd();
const settingsManager = SettingsManager.inMemory({
  retry: { enabled: false, provider: { maxRetries: 0 } },
  cacheWarming: 'off', compaction: { enabled: false },
});
const resourceLoader = new DefaultResourceLoader({
  cwd, agentDir: cwd, settingsManager, noExtensions: true, noContextFiles: true,
  noSkills: true, noPromptTemplates: true, noThemes: true,
  systemPrompt: 'Use only explicitly granted destination tools. No native file, command or delegation tools.',
});
await resourceLoader.reload();
requireVerified(resourceLoader.getExtensions().extensions.length === 0 && resourceLoader.getAgentsFiles().agentsFiles.length === 0);
const modelRuntime = await ModelRuntime.create({ authPath: cwd + '/auth.json', modelsPath: null, allowNetwork: false });
const provider = 'private-pi';
modelRuntime.registerProvider(provider, {
  name: provider, baseUrl: endpoint + '/v1', apiKey: 'offline-placeholder', api: 'openai-completions',
  models: [{ id: modelId, name: modelId, reasoning: false, input: ['text'], contextWindow: 128000,
    maxTokens: 8192, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
});
const model = modelRuntime.getModel(provider, modelId);
requireVerified(model?.baseUrl === endpoint + '/v1' && model.api === 'openai-completions');
const sessionManager = SessionManager.inMemory(cwd);
const calls = new Map();
let bound = false, finalText, steps = 0;
const customTools = specs.map(spec => ({
  name: spec.name, label: spec.name, description: spec.description, parameters: spec.inputSchema,
  executionMode: 'sequential',
  async execute(id, args, signal) {
    const call = calls.get(id);
    requireVerified(bound && call?.started && !call.used && call.name === spec.name &&
      isDeepStrictEqual(call.args,args) && !signal?.aborted);
    call.used = true;
    send({type:'call', id, name:spec.name, args});
    const reply = await read();
    requireVerified(reply.id === id && typeof reply.text === 'string' && !signal?.aborted);
    return {content:[{type:'text',text:reply.text}],details:{}};
  },
}));
const names = specs.map(s => s.name).sort();
const {session} = await createAgentSession({cwd, agentDir:cwd, modelRuntime, model, resourceLoader,
  sessionManager, settingsManager, tools:names, noTools:'builtin', customTools, thinkingLevel:'off'});
session.setAutoRetryEnabled(false);
session.setAutoCompactionEnabled(false);
requireVerified(isDeepStrictEqual(session.getActiveToolNames().sort(),names) &&
  session.model?.provider === provider && session.model.id === modelId && !sessionManager.getSessionFile());
send({type:'ready',id:session.sessionId,names});
const { prompt } = await read();
// Agent listeners run serially after AgentSession has appended the user entry.
session.agent.subscribe(async event => {
  if (event.type === 'turn_start') requireVerified(++steps <= 32);
  if (event.type === 'message_end' && event.message.role === 'user') {
    const entry = sessionManager.getLeafEntry();
    requireVerified(!bound && entry?.type === 'message' && entry.message.role === 'user' &&
      isDeepStrictEqual(entry.message.content,[{type:'text',text:prompt}]));
    send({type:'user',session:session.sessionId,id:entry.id});
    requireVerified((await read()).id === entry.id);
    bound = true;
  }
  if (event.type === 'message_end' && event.message.role === 'assistant') {
    const msg = event.message;
    requireVerified(bound && msg.provider === provider && msg.model === modelId &&
      ['stop','toolUse'].includes(msg.stopReason));
    for (const part of msg.content) {
      if (part.type !== 'toolCall') continue;
      requireVerified(msg.stopReason === 'toolUse' && names.includes(part.name) && !calls.has(part.id) && calls.size < 64);
      calls.set(part.id,{name:part.name,args:part.arguments});
    }
    if (msg.stopReason === 'stop') finalText = msg.content.filter(p=>p.type==='text').map(p=>p.text).join('');
  }
  if (event.type === 'tool_execution_start') {
    const call = calls.get(event.toolCallId);
    requireVerified(call && !call.started && event.toolName === call.name && isDeepStrictEqual(call.args,event.args));
    call.started = true;
  }
});
await session.prompt(prompt,{expandPromptTemplates:false});
requireVerified(bound && finalText?.trim() && [...calls.values()].every(call=>call.used));
send({type:'done',text:finalText});
session.dispose();
`;
