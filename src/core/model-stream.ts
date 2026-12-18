import type { ModelProtocol, ModelTestResult } from './model-testing.ts';

export const maxModelStreamBytes = 256 * 1024;
type TextPart = { text: string; closed: boolean };
type ResponseItem = { id: string; type: string; parts: Map<number, TextPart>; closed: boolean };
const object = (v: unknown): Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {};
const index = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

// The API runner and the CLI relay observe the same bounded SSE lifecycle.
export class ModelStream {
  terminal = false;
  private invalid = false;
  private bytes = 0;
  private decoder = new TextDecoder();
  private pending = '';
  private lines: string[] = [];
  private started = false;
  private responseId?: string;
  private stopReason?: string;
  private blocks = new Map<number, TextPart & { type: string }>();
  private items = new Map<number, ResponseItem>();
  private chatId?: string;
  private protocol: ModelProtocol;
  private result: ModelTestResult;
  private append: (text: unknown) => void;
  constructor(protocol: ModelProtocol, result: ModelTestResult, append: (text: unknown) => void) {
    this.protocol = protocol;
    this.result = result;
    this.append = append;
  }

  push(bytes: Uint8Array): void {
    if (this.terminal) return;
    this.bytes += bytes.byteLength;
    if (this.bytes > maxModelStreamBytes) {
      this.invalid = true;
      this.result.detail = '响应超过 256 KiB，已停止读取；完成状态未确认。';
      this.terminal = true;
      return;
    }
    this.pending += this.decoder.decode(bytes, { stream: true });
    // A trailing CR may be half of CRLF in the next network chunk.
    while (!this.terminal) {
      const end = this.pending.search(/[\r\n]/);
      if (end < 0 || (end === this.pending.length - 1 && this.pending[end] === '\r')) break;
      const line = this.pending.slice(0, end);
      const size = this.pending.slice(end, end + 2) === '\r\n' ? 2 : 1;
      this.pending = this.pending.slice(end + size);
      if (line) this.lines.push(line);
      else {
        this.frame(this.lines);
        this.lines = [];
      }
    }
  }

  finish(): void {
    if (this.pending.endsWith('\r')) this.push(Uint8Array.of(10));
    if (this.result.status !== 'completed' && this.result.status !== 'failed') {
      this.result.status = 'unconfirmed';
      if (this.invalid) this.result.detail = '响应事件顺序、文本或终态不一致，完成状态未确认。';
    }
  }

  private usage(input: unknown): void {
    const usage = object(input);
    const a = usage.input_tokens ?? usage.prompt_tokens;
    const b = usage.output_tokens ?? usage.completion_tokens;
    if (index(a)) this.result.inputTokens = a;
    if (index(b)) this.result.outputTokens = b;
  }

  private complete(valid: boolean): void {
    this.terminal = true;
    if (valid && !this.invalid && this.result.text.trim()) {
      this.result.status = 'completed';
      this.result.detail = '已收到文本及该协议的成功终态。';
    }
  }

  private frame(lines: string[]): void {
    const data = lines
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (!data) return;
    if (data === '[DONE]') {
      if (this.protocol === 'chat-completions')
        this.complete(this.started && this.stopReason === 'stop');
      return;
    }
    let event: Record<string, any>;
    try {
      event = object(JSON.parse(data));
    } catch {
      this.invalid = true;
      return;
    }
    const named = lines
      .find((l) => l.startsWith('event:'))
      ?.slice(6)
      .trim();
    if (named && named !== 'message' && named !== event.type) this.invalid = true;
    if (event.error || event.type === 'error' || event.type === 'response.failed') {
      this.result.status = 'failed';
      this.result.detail = '上游在流中返回错误，请检查权限、额度或模型兼容性。';
      this.terminal = true;
      return;
    }
    const envelope =
      this.protocol === 'anthropic-messages' ? object(event.message) : object(event.response);
    const model = this.protocol === 'chat-completions' ? event.model : envelope.model;
    if (typeof model === 'string') this.result.returnedModel = model.slice(0, 256);
    this.usage(envelope.usage ?? event.usage);
    if (this.protocol === 'anthropic-messages') this.messages(event);
    else if (this.protocol === 'openai-responses') this.responses(event);
    else this.chat(event);
  }

  private messages(event: Record<string, any>): void {
    if (event.type === 'message_start') {
      const message = object(event.message);
      if (
        this.started ||
        typeof message.id !== 'string' ||
        message.type !== 'message' ||
        message.role !== 'assistant'
      )
        this.invalid = true;
      this.started = true;
    } else if (event.type === 'content_block_start') {
      const block = object(event.content_block);
      if (!this.started || this.stopReason || !index(event.index) || this.blocks.has(event.index))
        this.invalid = true;
      if (!['text', 'thinking', 'redacted_thinking'].includes(block.type)) this.invalid = true;
      this.blocks.set(event.index, {
        type: block.type,
        text: typeof block.text === 'string' ? block.text : '',
        closed: false,
      });
      if (block.type === 'text') this.append(block.text);
    } else if (event.type === 'content_block_delta') {
      const block = this.blocks.get(event.index);
      if (!block || block.closed || this.stopReason) this.invalid = true;
      if (object(event.delta).type === 'text_delta') {
        const text = object(event.delta).text;
        if (block?.type !== 'text' || typeof text !== 'string') this.invalid = true;
        else block.text += text;
        this.append(text);
      }
    } else if (event.type === 'content_block_stop') {
      const block = this.blocks.get(event.index);
      if (!block || block.closed) this.invalid = true;
      else block.closed = true;
    } else if (event.type === 'message_delta') {
      if (!this.started || [...this.blocks.values()].some((b) => !b.closed) || this.stopReason)
        this.invalid = true;
      this.stopReason = object(event.delta).stop_reason;
    } else if (event.type === 'message_stop') {
      this.complete(
        this.started &&
          this.stopReason === 'end_turn' &&
          this.blocks.size > 0 &&
          [...this.blocks.values()].every((b) => b.closed),
      );
    } else if (typeof event.type === 'string' && event.type !== 'ping') this.invalid = true;
  }

  private responseTextMatches(item: Record<string, any>, observed: ResponseItem): boolean {
    if (item.id !== observed.id || item.type !== observed.type) return false;
    if (item.type === 'reasoning') return item.status === undefined || item.status === 'completed';
    if (
      item.type !== 'message' ||
      item.role !== 'assistant' ||
      item.status !== 'completed' ||
      !Array.isArray(item.content)
    )
      return false;
    return (
      item.content.length === observed.parts.size &&
      item.content.every(
        (part: any, i: number) =>
          part?.type === 'output_text' &&
          typeof part.text === 'string' &&
          observed.parts.get(i)?.text === part.text,
      )
    );
  }

  private responses(event: Record<string, any>): void {
    const response = object(event.response);
    if (event.type === 'response.created') {
      if (this.started || typeof response.id !== 'string' || !response.id) this.invalid = true;
      this.started = true;
      this.responseId = response.id;
    } else if (event.type === 'response.output_item.added') {
      const item = object(event.item);
      if (
        !this.started ||
        !index(event.output_index) ||
        this.items.has(event.output_index) ||
        typeof item.id !== 'string' ||
        [...this.items.values()].some((i) => i.id === item.id) ||
        !['message', 'reasoning'].includes(item.type)
      )
        this.invalid = true;
      this.items.set(event.output_index, {
        id: item.id,
        type: item.type,
        parts: new Map(),
        closed: false,
      });
    } else if (event.type === 'response.output_text.delta') {
      const item = this.items.get(event.output_index);
      if (
        !item ||
        item.type !== 'message' ||
        item.id !== event.item_id ||
        item.closed ||
        !index(event.content_index) ||
        typeof event.delta !== 'string'
      )
        this.invalid = true;
      else {
        const part = item.parts.get(event.content_index) ?? { text: '', closed: false };
        if (part.closed) this.invalid = true;
        part.text += event.delta;
        item.parts.set(event.content_index, part);
      }
      this.append(event.delta);
    } else if (event.type === 'response.output_text.done') {
      const item = this.items.get(event.output_index);
      const part = item?.parts.get(event.content_index);
      if (!item || item.id !== event.item_id || !part || part.closed || part.text !== event.text)
        this.invalid = true;
      else part.closed = true;
    } else if (event.type === 'response.output_item.done') {
      const item = this.items.get(event.output_index);
      if (!item || item.closed || !this.responseTextMatches(object(event.item), item))
        this.invalid = true;
      else item.closed = true;
    } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      const output = response.output;
      const valid =
        this.started &&
        response.id === this.responseId &&
        response.status === 'completed' &&
        !response.incomplete_details &&
        !response.error &&
        Array.isArray(output) &&
        output.length === this.items.size &&
        output.every((item: unknown, i: number) => {
          const observed = this.items.get(i);
          return observed && this.responseTextMatches(object(item), observed);
        });
      this.complete(event.type === 'response.completed' && valid);
    } else if (event.type === 'response.in_progress' && response.id !== this.responseId)
      this.invalid = true;
    else if (
      typeof event.type === 'string' &&
      ![
        'response.in_progress',
        'response.content_part.added',
        'response.content_part.done',
        'response.reasoning_summary_part.added',
        'response.reasoning_summary_part.done',
        'response.reasoning_summary_text.delta',
        'response.reasoning_summary_text.done',
        'response.reasoning_text.delta',
        'response.reasoning_text.done',
        'response.output_text.annotation.added',
      ].includes(event.type)
    )
      this.invalid = true;
  }

  private chat(event: Record<string, any>): void {
    if (typeof event.id === 'string') {
      if (this.chatId && this.chatId !== event.id) this.invalid = true;
      this.chatId = event.id;
    }
    for (const choice of Array.isArray(event.choices) ? event.choices : []) {
      if (choice.index !== 0) continue;
      if (this.stopReason) this.invalid = true;
      this.started = true;
      const delta = object(choice.delta);
      if (delta.tool_calls || delta.function_call) this.invalid = true;
      if (delta.role && delta.role !== 'assistant') this.invalid = true;
      this.append(delta.content);
      if (typeof choice.finish_reason === 'string') this.stopReason = choice.finish_reason;
    }
  }
}
