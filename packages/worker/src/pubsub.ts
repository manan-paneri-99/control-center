import { type Message, PubSub } from "@google-cloud/pubsub";
import type { OAuth2Client } from "google-auth-library";

export interface PushListenerOptions {
  projectId: string;
  subscription: string;
  authClient: OAuth2Client;
  onPush(): Promise<void>;
}

export function listenForPushes(options: PushListenerOptions): () => Promise<void> {
  const pubsub = new PubSub({ projectId: options.projectId, authClient: options.authClient });
  const subscription = pubsub.subscription(options.subscription);
  subscription.on("message", (message: Message) => {
    options.onPush().then(
      () => message.ack(),
      (err) => {
        console.error("push-triggered sync failed", err);
        message.nack();
      },
    );
  });
  subscription.on("error", (err) => {
    console.error("pubsub subscription error", err);
  });
  return () => subscription.close();
}
