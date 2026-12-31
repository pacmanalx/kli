/** The builders' pages (this one and the runbookbuilder's) hear kli leave, to close themselves. */

const RETRY_MS = 5000;

/** Calls `heard` once, when kli says goodbye. A connection that only drops is a kli that broke: it is tried again. */
export function onGoodbye(token: string, heard: () => void): () => void {
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  const connect = () => {
    socket = new WebSocket(`ws://${location.host}/api/alive?t=${encodeURIComponent(token)}`);
    socket.onmessage = (e) => {
      if (over || e.data !== "bye") return;
      over = true;
      // tells kli it was heard
      socket?.close();
      heard();
    };
    socket.onclose = () => {
      if (!over) retry = setTimeout(connect, RETRY_MS);
    };
  };
  connect();
  return () => {
    over = true;
    clearTimeout(retry);
    socket?.close();
  };
}

/** What a page that stayed says: all saved (the browser kept the tab), or with changes that only it has. */
export const goodbyeText = (unsaved: boolean) =>
  unsaved ? "Kli closed, and this page has changes not saved. Copy them before you close the tab: they are only here." : "Kli closed: you can close this tab.";
