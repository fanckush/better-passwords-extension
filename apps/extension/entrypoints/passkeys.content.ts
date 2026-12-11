import { FILL_MATCHES } from "@/src/config.ts";
import { type ContentMessage, send } from "@/src/messages.ts";
import { PASSKEY_CHANNEL, type PasskeyReply } from "@/src/passkeys/types.ts";

// Carries the page script's passkey requests (src/passkeys/page.ts) to the background, and its
// replies back (docs/passkeys.md). It adds nothing: what the page asks is checked in the
// background, and the reply is for this page's own request. Registered with the page script.
export default defineContentScript({
  matches: FILL_MATCHES,
  runAt: "document_start",
  registration: "runtime",
  noScriptStartedPostMessage: true,
  main(ctx) {
    const reply = (id: string, answer: PasskeyReply) =>
      window.postMessage({ channel: PASSKEY_CHANNEL, to: "page", id, reply: answer }, window.location.origin);

    ctx.addEventListener(window, "message", (event) => {
      const data = event.data as Record<string, unknown> | undefined;
      if (event.source !== window || data?.channel !== PASSKEY_CHANNEL || data.to !== "extension") return;
      if (typeof data.id !== "string") return;
      const id = data.id;
      if (data.type === "done") {
        void send({ type: "passkey-done", id }).catch(() => {});
        return;
      }
      if (data.type !== "request" || (data.kind !== "get" && data.kind !== "create")) return;
      void send({
        type: "passkey-request",
        id,
        kind: data.kind,
        conditional: data.conditional === true,
        options: data.options,
      }).then(
        (answer) => {
          if (answer.kind !== "pending") reply(id, answer);
        },
        // the extension can't answer (updated meanwhile, say): the browser's prompt does
        () => reply(id, { kind: "handoff" }),
      );
    });

    const onMessage = (message: ContentMessage, sender: { id?: string }) => {
      if (sender.id !== browser.runtime.id || message.type !== "passkey-reply") return false;
      reply(message.id, message.reply);
      return false;
    };
    browser.runtime.onMessage.addListener(onMessage);
    ctx.onInvalidated(() => browser.runtime?.onMessage.removeListener(onMessage));
  },
});
