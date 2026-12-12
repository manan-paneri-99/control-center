export interface IncomingMessage {
  chatId: string;
  text: string;
}

export type ReplyHandler = (message: IncomingMessage) => Promise<string | undefined>;

export interface Button {
  label: string;
  action?: string;
  url?: string;
}

export interface ActionEvent {
  chatId: string;
  action: string;
}

export interface ActionResult {
  toast?: string;
  buttons?: Button[];
}

export type ActionHandler = (event: ActionEvent) => Promise<ActionResult | undefined>;

export interface Channel {
  onReply(handler: ReplyHandler): void;
  onAction(handler: ActionHandler): void;
  /** Resolves to the sent message's id. */
  send(chatId: string, text: string, buttons?: Button[]): Promise<number>;
  start(): Promise<void>;
  stop(): Promise<void>;
}
