import { translate } from "./locale";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./app/router";
import { installInputMode } from "./app/input";
installInputMode();
const app = createApp(App).use(router);
app.config.globalProperties.$t = translate;
void router.isReady().then(() => app.mount("#app"));
