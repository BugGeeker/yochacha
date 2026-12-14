import { eventsUrl } from "../generated/client";
// 网络中断由浏览器自动重连。收到锁定或维护事件时由服务终止当前订阅。
export function subscribeEvents(handlers: {
  jobs: () => void;
  locked: () => void;
  maintenance: () => void;
  disconnected: () => void;
}) {
  const source = new EventSource(eventsUrl());
  let previous = "";
  const close = () => source.close();
  for (const type of ["locked", "maintenance"] as const)
    source.addEventListener(type, () => {
      close();
      handlers[type]();
    });
  source.addEventListener("jobs", (event) => {
    if (event.data !== previous) {
      previous = event.data;
      handlers.jobs();
    }
  });
  source.onerror = handlers.disconnected;
  return close;
}
