// @ts-nocheck
import * as React from 'react';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useInterval } from 'usehooks-ts';
import type { CommandResultDisplay } from '../../commands.js';
import { Byline } from '../../components/design-system/Byline.js';
import { KeyboardShortcutHint } from '../../components/design-system/KeyboardShortcutHint.js';
import { Markdown } from '../../components/Markdown.js';
import TextInput from '../../components/TextInput.js';
import { SpinnerGlyph } from '../../components/Spinner/SpinnerGlyph.js';
import { getSystemPrompt } from '../../constants/prompts.js';
import { useModalOrTerminalSize, useScrollTargetRef } from '../../context/modalContext.js';
import { getSystemContext, getUserContext } from '../../context.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import ScrollBox, { type ScrollBoxHandle } from '../../ink/components/ScrollBox.js';
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js';
import { setClipboard } from '../../ink/termio/osc.js';
import { Box, Text } from '../../ink.js';
import { getActiveAgentForInput } from '../../state/selectors.js';
import type { LocalJSXCommandOnDone } from '../../types/command.js';
import type { Message } from '../../types/message.js';
import { createAbortController } from '../../utils/abortController.js';
import { type BtwExchange, type BtwHistory, getBtwHistory, type HiddenQuestion } from '../../utils/btwHistory.js';
import { saveGlobalConfig } from '../../utils/config.js';
import { dedupeName, forkToBackground } from '../../utils/background/fork.js';
import { getBackgroundBlock } from '../../utils/background/gate.js';
import { listJobs } from '../../utils/background/jobs.js';
import { errorMessage } from '../../utils/errors.js';
import { isFullscreenEnvEnabled } from '../../utils/fullscreen.js';
import { type CacheSafeParams, getLastCacheSafeParams } from '../../utils/forkedAgent.js';
import { createSystemMessage, createUserMessage, getMessagesAfterCompactBoundary } from '../../utils/messages.js';
import type { ProcessUserInputContext } from '../../utils/processUserInput/processUserInput.js';
import { buildBtwForkPrompt, clearBtwExchanges, openBtwHistory, runSideQuestion, type SideQuestionRetry } from '../../utils/sideQuestion.js';
import { asSystemPrompt } from '../../utils/systemPromptType.js';
import { truncateToWidth } from '../../utils/truncate.js';
import { stepBrowse, VISIBLE_HISTORY } from './browse.js';
type BtwComponentProps = {
  asked: SideAsk;
  history: BtwHistory;
  context: ProcessUserInputContext;
  onDone: (result?: string, options?: {
    display?: CommandResultDisplay;
    nextInput?: string;
  }) => void;
};
type RetryState = SideQuestionRetry & {
  retryAt: number;
};
/** One side question and how far it is. It goes on without the panel while it is hidden. */
type SideAsk = HiddenQuestion & {
  question: string;
  response: string | null;
  error: string | null;
  retry: RetryState | null;
  /** What it looked up last. */
  activity: string | null;
  /** The answer so far; read when the panel next draws. */
  partial: string;
  /** Called on every change; replaced by whoever watches it now. */
  onChange?: () => void;
};
const settled = (ask: SideAsk) => ask.response !== null || ask.error !== null;
function answeredAsk({
  question,
  response
}: BtwExchange): SideAsk {
  return {
    question,
    response,
    error: null,
    retry: null,
    activity: null,
    partial: '',
    abort: () => {}
  };
}
function startAsk(question: string, context: ProcessUserInputContext): SideAsk {
  const abortController = createAbortController();
  const ask: SideAsk = {
    question,
    response: null,
    error: null,
    retry: null,
    activity: null,
    partial: '',
    abort: () => abortController.abort()
  };
  const update = (change: Partial<SideAsk>) => {
    if (abortController.signal.aborted) return;
    Object.assign(ask, change);
    ask.onChange?.();
  };
  void (async () => {
    try {
      const agent = getViewedAgent(context);
      const result = await runSideQuestion({
        question,
        agentId: agent?.id,
        cacheSafeParams: await buildCacheSafeParams(context, agent),
        abortController,
        onRetry: next => update({
          retry: {
            ...next,
            retryAt: Date.now() + next.retryInMs
          }
        }),
        onActivity: activity => update({
          activity
        }),
        onText: text => {
          ask.partial = text;
        }
      });
      if (result.aborted) return;
      update(result.response ? {
        response: result.response
      } : {
        error: 'No response received'
      });
    } catch (err) {
      update({
        error: errorMessage(err) || "Couldn't get a response"
      });
    }
  })();
  return ask;
}
/** Lets a question finish without the panel; a notice says when, and bare `/btw` shows it. */
function hideAsk(ask: SideAsk, history: BtwHistory, context: ProcessUserInputContext) {
  // The conversation it was asked in is gone.
  if (getBtwHistory() !== history) return void ask.abort();
  history.hidden.push(ask);
  ask.onChange = () => {
    if (!settled(ask)) return;
    ask.onChange = undefined;
    const name = oneLine(ask.question, 60);
    context.appendSystemMessage?.(ask.error ? createSystemMessage(`Side question failed: ${name} · /btw to see why`, 'warning') : createSystemMessage(`Side question answered: ${name} · /btw to read it`, 'notice'));
  };
  // It may have finished just before.
  ask.onChange();
}
const CHROME_ROWS = 4;
const OUTER_CHROME_ROWS = 8;
const SCROLL_LINES = 3;
const COPIED_NOTICE_MS = 2000;
const FORK_NAME_MAX = 24;
const AGENT_START_OMITTED = "[The start of this agent's transcript, with its prompt, is not available.]";
function BtwSideQuestion({
  asked,
  history,
  context,
  onDone
}: BtwComponentProps) {
  // The question shown last; a follow-up typed in the panel replaces it.
  const [ask, setAsk] = useState(asked);
  const askRef = useRef(ask);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const {
    question,
    response,
    error,
    retry,
    activity
  } = ask;
  const [draft, setDraft] = useState('');
  const [cursorOffset, setCursorOffset] = useState(0);
  // After Ctrl+X the next key is a command, not text.
  const chordRef = useRef(false);
  const [chord, setChord] = useState(false);
  const [frame, setFrame] = useState(0);
  // Earlier exchanges, snapshotted at open: the answer to this question lands
  // in history while the panel is up, and must not list itself above itself.
  const [previous, setPrevious] = useState<readonly BtwExchange[]>(() => history.exchanges.filter(e => !(e.question === asked.question && e.response === asked.response)));
  const previousRef = useRef(previous);
  const browsedRef = useRef<number | null>(null);
  const [browsed, setBrowsed] = useState<number | null>(null);
  const [copyCount, setCopyCount] = useState(0);
  const [forking, setForking] = useState(false);
  const forkingRef = useRef(false);
  const dismissedRef = useRef(false);
  const scrollRef = useRef<ScrollBoxHandle>(null);
  const scrollTargetRef = useScrollTargetRef();
  const [linesBelow, setLinesBelow] = useState(0);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const attachScrollBox = useCallback((box: ScrollBoxHandle | null) => {
    unsubscribeRef.current?.();
    scrollRef.current = box;
    if (scrollTargetRef) scrollTargetRef.current = box;
    const measure = () => setLinesBelow(Math.max(0, box.getScrollHeight() - box.getScrollTop() - box.getPendingDelta() - box.getViewportHeight()));
    unsubscribeRef.current = box ? box.subscribe(measure) : null;
  }, [scrollTargetRef]);
  const {
    rows,
    columns
  } = useModalOrTerminalSize(useTerminalSize());
  useInterval(() => setFrame(f => f + 1), response || error ? null : 80);
  useEffect(() => {
    if (!copyCount) return;
    const timer = setTimeout(setCopyCount, COPIED_NOTICE_MS, 0);
    return () => clearTimeout(timer);
  }, [copyCount]);
  function close() {
    dismissedRef.current = true;
    onDone(undefined, {
      display: 'skip'
    });
  }
  function showBrowsed(next: number | null) {
    browsedRef.current = next;
    setBrowsed(next);
    scrollRef.current?.scrollTo(0);
  }
  function browse(direction: 'older' | 'newer', wrap = false) {
    const next = stepBrowse(previousRef.current.length, browsedRef.current, direction, wrap);
    if (next !== browsedRef.current) showBrowsed(next);
  }
  function askNext(value: string) {
    const next = value.trim();
    if (!next) {
      close();
      return;
    }
    // The answer in progress comes first; the text stays for after it.
    if (!response && !error || forkingRef.current) return;
    previousRef.current = history.exchanges;
    setPrevious(history.exchanges);
    showBrowsed(null);
    setDraft('');
    setCursorOffset(0);
    askRef.current = startAsk(next, context);
    setAsk(askRef.current);
  }
  // Fork the question into a background session that inherits this
  // conversation and the answer; the panel closes and a notice names the fork.
  async function fork() {
    forkingRef.current = true;
    setForking(true);
    let notice;
    try {
      const name = dedupeName(forkName(question), (await listJobs()).flatMap(j => j.name ? [j.name] : []));
      const short = await forkToBackground({
        appState: context.getAppState(),
        prompt: buildBtwForkPrompt({ question, response }, previousRef.current),
        name,
        replyOnResume: false
      });
      notice = createSystemMessage(`⑂ forked ${name} (${short})`, 'notice');
    } catch (err) {
      notice = createSystemMessage(`Couldn't fork: ${errorMessage(err)}`, 'warning');
    }
    // A notice only the user sees: the conversation is not told about the fork.
    context.appendSystemMessage?.(notice);
    close();
  }
  // Runs after the input has seen the same key.
  function handleKeyDown(e: KeyboardEvent) {
    if (forkingRef.current) {
      e.preventDefault();
      return;
    }
    if (e.ctrl && (e.key === 'c' || e.key === 'd')) {
      e.preventDefault();
      close();
      return;
    }
    if (chordRef.current) {
      e.preventDefault();
      chordRef.current = false;
      setChord(false);
      runCommand(e.key);
      return;
    }
    if (e.ctrl && e.key === 'x') {
      e.preventDefault();
      chordRef.current = true;
      setChord(true);
      return;
    }
    if (e.key === 'escape') {
      e.preventDefault();
      if (browsedRef.current !== null) showBrowsed(null);else close();
      return;
    }
    if (e.key === 'tab' && !e.ctrl && !e.meta) {
      e.preventDefault();
      browse(e.shift ? 'newer' : 'older', true);
      return;
    }
    if ((e.key === 'left' || e.key === 'right') && e.shift && !(e.ctrl || e.meta || e.fn || e.superKey)) {
      e.preventDefault();
      browse(e.key === 'left' ? 'older' : 'newer');
      return;
    }
    if (e.key === 'up' || e.ctrl && e.key === 'p') {
      e.preventDefault();
      scrollRef.current?.scrollBy(-SCROLL_LINES);
    }
    if (e.key === 'down' || e.ctrl && e.key === 'n') {
      e.preventDefault();
      scrollRef.current?.scrollBy(SCROLL_LINES);
    }
    // In fullscreen these keys arrive through the scroll target instead.
    if (!isFullscreenEnvEnabled() && (e.key === 'pageup' || e.key === 'pagedown')) {
      e.preventDefault();
      const page = Math.max(1, (scrollRef.current?.getViewportHeight() ?? 1) - 1);
      scrollRef.current?.scrollBy(e.key === 'pageup' ? -page : page);
    }
  }
  function runCommand(key: string) {
    const browsedNow = browsedRef.current !== null ? previousRef.current[browsedRef.current] : undefined;
    const shownResponse = browsedNow ? browsedNow.response : response;
    if (key === 'h' && !settled(askRef.current)) {
      // Tearing the panel down any other way than dismissing it hides the question.
      onDone(undefined, {
        display: 'skip'
      });
    } else if (key === 'x' && previousRef.current.length > 0) {
      clearBtwExchanges(previousRef.current);
      // Answers not read yet are cleared too; questions still being answered go on.
      history.hidden.splice(0, Infinity, ...history.hidden.filter(q => !settled(q as SideAsk)));
      previousRef.current = [];
      setPrevious([]);
      showBrowsed(null);
    } else if (key === 'f' && canFork && !browsedNow) {
      void fork();
    } else if (key === 'c' && shownResponse) {
      // setClipboard returns the OSC 52 sequence; the caller writes it.
      void setClipboard(shownResponse).then(raw => {
        if (raw) process.stdout.write(raw);
      });
      setCopyCount(n => n + 1);
    } else if (key === 's' && shownResponse) {
      dismissedRef.current = true;
      onDone(undefined, {
        display: 'skip',
        nextInput: `From a side question, "${(browsedNow?.question ?? question).trim()}":\n\n${shownResponse}\n\n`
      });
    }
  }
  useEffect(() => {
    ask.onChange = () => {
      if (settled(ask)) showBrowsed(null);
      refresh();
    };
    // It may have changed before this effect ran.
    refresh();
  }, [ask]);
  useEffect(() => () => {
    const last = askRef.current;
    last.onChange = undefined;
    if (settled(last)) return;
    if (dismissedRef.current) last.abort();else hideAsk(last, history, context);
  }, []);
  const listed = previous.slice(-VISIBLE_HISTORY);
  const hiddenCount = previous.length - listed.length;
  const browsedExchange = browsed !== null ? previous[browsed] : null;
  const historyRows = listed.length + (hiddenCount > 0 ? 1 : 0);
  const questionWidth = Math.max(20, columns - 7);
  const maxContentHeight = Math.max(5, rows - CHROME_ROWS - OUTER_CHROME_ROWS - historyRows);
  const canFork = !!response && getBackgroundBlock() === null;
  const prefix = chord ? '' : 'ctrl+x ';
  return <Box flexDirection="column" tabIndex={0} autoFocus={true} onKeyDown={handleKeyDown}>
      {hiddenCount > 0 && <Text dimColor={true}>(+{hiddenCount} earlier /btw)</Text>}
      {listed.map((exchange, i) => {
      const index = hiddenCount + i;
      return <Text key={index} dimColor={browsed !== index} bold={browsed === index}>
            /btw {oneLine(exchange.question, questionWidth)}
          </Text>;
    })}
      <Text>
        <Text bold={!browsedExchange} dimColor={!!browsedExchange}>
          /btw{' '}
        </Text>
        <Text dimColor={true}>{oneLine(question, questionWidth)}</Text>
      </Text>
      <Box marginTop={1} marginLeft={2} maxHeight={maxContentHeight}>
        <ScrollBox ref={attachScrollBox} flexDirection="column" flexGrow={1} stickyScroll={false}>
          {browsedExchange ? <Markdown>{browsedExchange.response}</Markdown> : error ? <Text color="error">{error}</Text> : response ? <Markdown>{response}</Markdown> : <>
              {ask.partial.trim() && <Markdown>{ask.partial}</Markdown>}
              <AnsweringStatus frame={frame} retry={retry} activity={activity} />
            </>}
        </ScrollBox>
      </Box>
      <Box height={1} marginLeft={2}>
        {linesBelow > 0 && <Text dimColor={true}>↓ {linesBelow} more {linesBelow === 1 ? 'line' : 'lines'} · ↑/↓ or pgup/pgdn to scroll</Text>}
      </Box>
      <Box>
        <Text dimColor={true}>{'› '}</Text>
        <TextInput value={draft} onChange={setDraft} onSubmit={askNext} inputFilter={input => chordRef.current ? '' : input} placeholder="Ask a follow-up…" multiline={false} disableCursorMovementForUpDownKeys={true} disableEscapeDoublePress={true} showCursor={true} focus={!forking} columns={questionWidth} cursorOffset={cursorOffset} onChangeCursorOffset={setCursorOffset} />
      </Box>
      <Box marginTop={1}>
        <Text dimColor={true}>
          <Byline>
            {previous.length > 0 && <KeyboardShortcutHint shortcut="tab" action="browse" />}
            {(browsedExchange || response) && (copyCount > 0 ? <Text color="success">Copied to clipboard</Text> : <KeyboardShortcutHint shortcut={`${prefix}c`} action="copy" />)}
            {(browsedExchange || response) && <KeyboardShortcutHint shortcut={`${prefix}s`} action="send to main prompt" />}
            {canFork && !browsedExchange && (forking ? <Text>Forking…</Text> : <KeyboardShortcutHint shortcut={`${prefix}f`} action="fork" />)}
            {previous.length > 0 && <KeyboardShortcutHint shortcut={`${prefix}x`} action="clear history" />}
            {!browsedExchange && !response && !error && <KeyboardShortcutHint shortcut={`${prefix}h`} action="hide" />}
            <KeyboardShortcutHint shortcut="esc" action={browsedExchange ? "go back" : response || error ? "close" : "stop"} />
          </Byline>
        </Text>
      </Box>
    </Box>;
}
function AnsweringStatus({
  frame,
  retry,
  activity
}: {
  frame: number;
  retry: RetryState | null;
  activity: string | null;
}) {
  // Once the backoff elapses the retry is in flight; back to "Answering…".
  if (!retry || retry.retryAt <= Date.now()) {
    return <Box>
        <SpinnerGlyph frame={frame} messageColor="text" />
        <Text>Answering…</Text>
        {activity && <Text dimColor={true} wrap="truncate-end"> · {activity}</Text>}
      </Box>;
  }
  return <Box>
      <SpinnerGlyph frame={frame} messageColor="text" />
      <Text>{retryLabel(retry.status)}</Text>
      <Text dimColor={true}> · retrying…</Text>
    </Box>;
}
function retryLabel(status: number | undefined): string {
  switch (status) {
    case 429:
      return 'Rate limited';
    case 529:
      return 'API overloaded';
    case 401:
    case 403:
      return 'Authentication failed';
    default:
      return 'API error';
  }
}
/** "Name one fruit, one word" → "name-one-fruit"; capped, as unspaced (CJK) text is one word. */
function forkName(question: string): string {
  const name = question.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 3).join('-') || 'btw';
  return Array.from(name).slice(0, FORK_NAME_MAX).join('');
}
function oneLine(text: string, width: number): string {
  return truncateToWidth(text.replace(/\s+/g, ' ').trim(), width);
}

/**
 * Build CacheSafeParams for the side question fork.
 *
 * The preferred source is getLastCacheSafeParams — the exact
 * systemPrompt/userContext/systemContext bytes the main thread sent on its
 * last request (captured in stopHooks). Reusing them guarantees a byte-
 * identical prefix and thus a prompt cache hit. We pair these with the
 * current toolUseContext (for thinkingConfig/tools) and current messages
 * (for up-to-date context).
 *
 * Fallback (first turn before stop hooks fire, or prompt-suggestion
 * disabled): rebuild from scratch. This may miss the cache if the main loop
 * applied buildEffectiveSystemPrompt extras (--agent, --system-prompt,
 * --append-system-prompt, coordinator mode).
 */
function stripInProgressAssistantMessage(messages: Message[]): Message[] {
  const last = messages.at(-1);
  if (last?.type === 'assistant' && last.message.stop_reason === null) {
    return messages.slice(0, -1);
  }
  return messages;
}
/** The agent whose transcript is on screen: the question is about its work, not the main conversation's. */
function getViewedAgent(context: ProcessUserInputContext) {
  const active = getActiveAgentForInput(context.getAppState());
  return active.type === 'leader' ? undefined : active.task;
}
async function buildCacheSafeParams(context: ProcessUserInputContext, agent: ReturnType<typeof getViewedAgent>): Promise<CacheSafeParams> {
  // Read when the question is asked: the conversation goes on while the panel is open.
  const messages = agent ? agent.messages ?? [] : context.getLatestMessages?.() ?? context.messages;
  const latest = getMessagesAfterCompactBoundary(stripInProgressAssistantMessage(messages));
  const lacksStart = agent && latest.find(m => m.type === 'user' || m.type === 'assistant')?.type !== 'user';
  const forkContextMessages = lacksStart ? [createUserMessage({
    content: AGENT_START_OMITTED,
    isMeta: true
  }), ...latest] : latest;
  const saved = getLastCacheSafeParams();
  if (saved) {
    return {
      systemPrompt: saved.systemPrompt,
      userContext: saved.userContext,
      systemContext: saved.systemContext,
      toolUseContext: context,
      forkContextMessages
    };
  }
  const [rawSystemPrompt, userContext, systemContext] = await Promise.all([getSystemPrompt(context.options.tools, context.options.mainLoopModel, [], context.options.mcpClients), getUserContext(), getSystemContext()]);
  return {
    systemPrompt: asSystemPrompt(rawSystemPrompt),
    userContext,
    systemContext,
    toolUseContext: context,
    forkContextMessages
  };
}
export async function call(onDone: LocalJSXCommandOnDone, context: ProcessUserInputContext, args: string): Promise<React.ReactNode> {
  const question = args?.trim();
  const history = await openBtwHistory();
  if (!question) {
    // Bare /btw returns to a hidden question, or else to the last answer.
    const last = history.exchanges.at(-1);
    const asked = history.hidden.pop() as SideAsk | undefined ?? (last && answeredAsk(last));
    if (!asked) {
      onDone('Usage: /btw <your question>', {
        display: 'system'
      });
      return null;
    }
    // Until the panel watches it, nothing more is to be announced.
    asked.onChange = undefined;
    return <BtwSideQuestion history={history} asked={asked} context={context} onDone={onDone} />;
  }
  saveGlobalConfig(current => ({
    ...current,
    btwUseCount: current.btwUseCount + 1
  }));
  return <BtwSideQuestion history={history} asked={startAsk(question, context)} context={context} onDone={onDone} />;
}
