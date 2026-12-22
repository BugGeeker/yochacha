import { eventsUrl } from "../generated/client";
export function subscribeEvents(handlers: {
  jobs: () => void;
  favorites?: () => void;
  locked: () => void;
  maintenance: () => void;
  disconnected: () => void;
  reconnected?: () => void;
}) {
  let previous = "";
  let interrupted = false;
  let retry: number | undefined;
  let source: EventSource;
  function close() {
    clearTimeout(retry);
    source.close();
  }
  function connect() {
    source = new EventSource(eventsUrl());
    for (const type of ["locked", "maintenance"] as const)
      source.addEventListener(type, () => {
        close();
        handlers[type]();
      });
    source.addEventListener("favorites", () => handlers.favorites?.());
    source.addEventListener("jobs", (event) => {
      if (event.data !== previous) {
        previous = event.data;
        handlers.jobs();
      }
    });
    source.onerror = () => {
      // 浏览器会自行重连网络中断的流。HTTP 错误可能彻底关闭订阅，需重新建立。
      if (source.readyState === EventSource.CLOSED)
        retry = window.setTimeout(connect, 3000);
      if (!interrupted) handlers.disconnected();
      interrupted = true;
    };
    source.onopen = () => {
      if (interrupted) handlers.reconnected?.();
      interrupted = false;
    };
  }
  connect();
  return close;
}
