import { translate } from "./locale";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./app/router";
import { installInputMode } from "./app/input";
import { installDragMarker } from "./shared/drag";
import { start } from "./app/startup";

void start(async () => {
  installInputMode();
  installDragMarker();
  const app = createApp(App).use(router);
  app.config.globalProperties.$t = translate;
  await router.isReady();
  return app;
});
