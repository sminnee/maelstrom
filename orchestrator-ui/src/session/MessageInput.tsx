import { useRef } from 'react';
import { withoutRef, type Attachment } from '../api/attachments';
import { useLayoutMode } from '../layout/useLayoutMode';
import { actionIcon } from '../ui/actionIcons';
import { AppButton } from '../ui/AppButton';
import { AttachField } from '../ui/AttachField';
import { IconButton } from '../ui/IconButton';
import { KeyHint } from '../ui/KeyHint';
import { retainedKey } from '../ui/retained';
import { TextArea } from '../ui/TextArea';
import { Toggle } from '../ui/Toggle';
import { useRetained } from '../ui/useRetained';
import type { VoiceControls } from '../voice/useVoice';
import styles from './MessageInput.module.css';

/** An unsent reply, held so switching panel tabs does not lose it. */
interface Held {
  text: string;
  attached: Attachment[];
}

const EMPTY: Held = { text: '', attached: [] };

export function MessageInput({
  project,
  bucket,
  agentId,
  onSend,
  onRun,
  disabled,
  inline,
  voice,
  compactFirst,
  placeholder,
}: {
  project: string;
  /** Groups this agent's images in the task repo. */
  bucket: string;
  /**
   * Whose input this is. Held text is keyed by it, so switching tabs and coming
   * back finds this agent's reply and not another's. Unset holds nothing.
   */
  agentId?: string;
  /** Resolves once the agent took the message; a rejection keeps the text for a retry. */
  onSend: (text: string, attachments: Attachment[]) => void | Promise<unknown>;
  /** Resolves once the host ran the command of a `!` line. */
  onRun: (command: string) => void | Promise<unknown>;
  disabled?: boolean;
  /**
   * Drawn inside a card, as a reply to what the agent last said, rather than
   * as the foot of the session tab. It takes its own accessible name and
   * holds its own text, so the two can be on the page at once.
   */
  inline?: boolean;
  /** **Voice mode**: the Voice toggle and the mic beside Send. Unset draws neither. */
  voice?: VoiceControls;
  /** **Compact first**: the toggle beside Send. Unset draws none. */
  compactFirst?: { on: boolean; onChange: (on: boolean) => void };
  /** The field's words when empty, in place of the default. */
  placeholder?: string;
}) {
  // The text and its attachments move together: an image's ref lives in the
  // text, so holding one without the other would restore a ref to an image the
  // strip no longer offers to remove.
  const [held, setHeld, release] = useRetained(
    agentId ? (inline ? retainedKey.reply(agentId) : retainedKey.message(agentId)) : null,
    EMPTY,
  );
  const { text, attached } = held;
  const setText = (next: React.SetStateAction<string>) =>
    setHeld((was) => ({
      ...was,
      text: typeof next === 'function' ? next(was.text) : next,
    }));
  const setAttached = (next: React.SetStateAction<Attachment[]>) =>
    setHeld((was) => ({
      ...was,
      attached: typeof next === 'function' ? next(was.attached) : next,
    }));
  const sendButton = useRef<HTMLButtonElement>(null);
  // A soft keyboard's Enter means a newline, so only the button sends there.
  // On a hardware keyboard Enter sends, which is what a power tool wants.
  const enterSends = useLayoutMode() !== 'narrow';
  const trimmed = text.trim();
  // An image with no words is a message in its own right, so either one is
  // enough to send. The server's own rule says the same.
  const canSend = Boolean(trimmed) || attached.length > 0;
  // The button owns the send: pending, failed, retried. Enter presses it, so
  // both paths share one state.
  const send = async () => {
    if (!canSend) return;
    // The `!` prefix is the instruction, so it does not travel with the command.
    // An attached image writes a markdown ref, which also starts with `!`, so
    // only a line with nothing attached can be a command.
    if (attached.length === 0 && trimmed.startsWith('!')) {
      const command = trimmed.slice(1).trim();
      if (!command) return;
      await onRun(command);
      // The branch above guarantees nothing is attached, so releasing clears the
      // same field a `setText('')` would -- and drops the stored key with it,
      // rather than leaving one holding an empty message.
      release();
      return;
    }
    // Only an image goes to the agent as an image block: the host refuses a
    // turn with any other file. A file travels as its link in the text.
    await onSend(
      trimmed,
      attached.filter((a) => a.kind === 'image'),
    );
    // Sent, so the held copy is spent. One call, because resetting the value
    // and dropping the stored one have to happen together.
    release();
  };
  return (
    <div className={styles.form} data-inline={inline ? '' : undefined}>
      <AttachField
        actions={
          <>
            {compactFirst && (
              <Toggle
                label="Compact first"
                title="Compact the session before the message goes"
                on={compactFirst.on}
                onChange={compactFirst.onChange}
                disabled={disabled}
              />
            )}
            {voice?.available && <VoiceButtons voice={voice} disabled={disabled} />}
            {/* A soft keyboard's Enter is a newline, so the hint shows only where Enter sends. */}
            {enterSends && !disabled && (
              <span className={styles.enterHint} title="Enter sends; Shift+Enter is a new line">
                <KeyHint>Enter</KeyHint>
              </span>
            )}
            <IconButton
              icon="send"
              label="Send"
              size="large"
              ref={sendButton}
              disabled={disabled || !canSend}
              onClick={send}
            />
          </>
        }
        className={styles.attach}
        project={project}
        bucket={bucket}
        attached={attached}
        disabled={disabled}
        onAttach={(a) => {
          setAttached((was) => [...was, a]);
          // The ref goes in the text so the reader sees the image in the
          // transcript; an image's bytes travel separately, so the model sees
          // it now. A file's link names its path, which the agent reads.
          setText((was) => (was ? `${was}\n\n${a.markdown}` : a.markdown));
        }}
        onRemove={(image) => {
          setAttached((was) => was.filter((w) => w.url !== image.url));
          setText((was) => withoutRef(was, image));
        }}
      >
        <TextArea
          grow
          className={styles.input}
          aria-label={inline ? 'Reply to agent' : 'Message to agent'}
          placeholder={
            placeholder ??
            (disabled
              ? 'The agent has exited.'
              : inline
                ? 'Reply to the agent…'
                : 'Say something to the agent, or !run a command…')
          }
          value={text}
          disabled={disabled}
          rows={inline ? 1 : 2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (enterSends && e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              sendButton.current?.click();
            }
          }}
        />
      </AttachField>
      {voice?.on && voice.error && (
        <p className={styles.voiceError} role="alert">
          {voice.error}
        </p>
      )}
    </div>
  );
}

/** The Voice toggle and, while voice is on, the mic. */
function VoiceButtons({ voice, disabled }: { voice: VoiceControls; disabled?: boolean }) {
  const micLabel =
    voice.mic === 'recording' ? 'Stop and send' : voice.speaking ? 'Stop reply and talk' : 'Talk';
  return (
    <>
      <IconButton
        icon="mic"
        label="Voice"
        className={styles.voice}
        aria-pressed={voice.on}
        // An agent that exits while voice is on can still be turned off.
        disabled={disabled && !voice.on}
        onClick={voice.toggle}
      />
      {voice.on && (
        <AppButton
          icon={actionIcon('talk')}
          variant={voice.mic === 'recording' ? 'danger' : 'ghost'}
          className={styles.mic}
          data-mic={voice.mic}
          disabled={disabled || voice.mic === 'sending'}
          onClick={voice.tapMic}
        >
          {voice.mic === 'sending' ? 'Sending…' : micLabel}
        </AppButton>
      )}
    </>
  );
}
