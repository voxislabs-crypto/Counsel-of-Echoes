import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { RunStore } from "../store/runStore.js";
import {
  isAllowedLocalHost,
  isAllowedLocalOrigin,
  readSecurityHeaders,
} from "./security.js";
import type { RunPresence } from "./runPresence.js";
import { isPublicRunEvent } from "./runEventVisibility.js";

type ClientState = {
  socket: WebSocket;
  subscribedRunId?: string;
};

export function attachCouncilWebSocket(server: Server, store: RunStore, presence?: RunPresence) {
  const wss = new WebSocketServer({ noServer: true });
  const clients = new Set<ClientState>();

  server.on("upgrade", (request, socket, head) => {
    const headers = readSecurityHeaders(request);
    if (
      !request.url?.startsWith("/ws") ||
      !headers ||
      headers.csrf !== undefined ||
      !isAllowedLocalHost(headers.host, request.socket.localPort) ||
      !isAllowedLocalOrigin(
        headers.origin,
        headers.host,
        request.socket.localPort,
      )
    ) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(request, socket, head, (websocket) => {
      const state: ClientState = { socket: websocket };
      clients.add(state);

      websocket.on("message", (raw) => {
        try {
          const message = JSON.parse(raw.toString()) as {
            type?: string;
            runId?: string;
          };

          if (message.type === "subscribe" && message.runId) {
            if (state.subscribedRunId !== message.runId) {
              if (state.subscribedRunId) presence?.unsubscribe(state.subscribedRunId);
              presence?.subscribe(message.runId);
              state.subscribedRunId = message.runId;
            }
            const run = store.getRun(message.runId);

            if (run) {
              for (const event of run.events) {
                if (!isPublicRunEvent(event.type)) continue;
                websocket.send(JSON.stringify(event));
              }
            }
          }
        } catch {
          websocket.send(
            JSON.stringify({
              type: "error",
              message: "Invalid websocket message",
            }),
          );
        }
      });

      websocket.on("close", () => {
        if (state.subscribedRunId) presence?.unsubscribe(state.subscribedRunId);
        clients.delete(state);
      });
    });
  });

  store.subscribe((event) => {
    for (const client of clients) {
      if (
        client.subscribedRunId === event.runId &&
        client.socket.readyState === client.socket.OPEN
      ) {
        if (isPublicRunEvent(event.type)) client.socket.send(JSON.stringify(event));
      }
    }
  });
}
