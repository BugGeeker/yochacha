import { translate } from "./locale";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./app/router";
import { installInputMode } from "./app/input";
import { start } from "./app/startup";
import "./shared/imageVisibility";

void start(async () => {
  installInputMode();
  const app = createApp(App).use(router);
  app.config.globalProperties.$t = translate;
  await router.isReady();
  return app;
});
