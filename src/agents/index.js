'use strict';

// Chat agents. Each adapter module exports:
//   id, label, shortLabel, defaultCommand
//   configKeys { command, model, effort, mode }   keys in config.json
//   Chat         class: new Chat({ command, cwd, env, sessionId, model, effort, mode,
//                                  detectSince, onEvent, onExit })
//                with start(), send(text), interrupt(), respondPermission(id, optionId),
//                setModel(v), setEffort(v), setMode(id), stop()
//   terminalArgs({ cwd, sessionId, model, effort, mode })  CLI args that continue
//                the same conversation in the terminal view
//   detectSession(cwd, currentId, sinceMs) | null
//   newSessionId()  id for a new conversation, or null if the agent assigns it
//
// Chat events sent to the renderer (onEvent):
//   session {id}                 conversation id in use (save it on the tab)
//   meta {models, model, effort, modes, mode, commands}
//   history {events}             earlier conversation, rendered without animation
//   user {text}                  a user message (history only)
//   text {key, delta | text, plain?}   assistant text, streamed or whole
//   status {text}                what the agent is doing right now
//   tool {id, name, summary, input} / tool_result {id, error, output}
//   permission {requestId, title, detail, options:[{id,label,kind,primary}]}
//   mode {mode} / model_resolved {resolved} / commands {commands} / term_only {names}
//   info {model, cwd} / title {title} / notice {text, error}
//   turn_end {error, stopped}

const claude = require('./claude');
const antigravity = require('./antigravity');

const AGENTS = { claude, antigravity };

module.exports = { AGENTS, get: (id) => AGENTS[id] || null };
