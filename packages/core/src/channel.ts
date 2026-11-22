export interface IncomingMessage {
  chatId: string;
  text: string;
}

export type ReplyHandler = (message: IncomingMessage) => Promise<string | undefined>;

export interface Channel {
  onReply(handler: ReplyHandler): void;
  send(chatId: string, text: string): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}
