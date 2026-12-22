import { createRouter, createWebHistory } from "vue-router";
import Studio from "../../views/Studio.vue";
if ("scrollRestoration" in history) history.scrollRestoration = "manual";
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: "/settings",
      name: "settings",
      component: () => import("../../features/account/Manage.vue"),
    },
    { path: "/", name: "collections", component: Studio },
    {
      path: "/favorites/:folderId([a-f0-9-]{36})?",
      name: "favorites",
      component: Studio,
    },
    { path: "/media", name: "assets", component: Studio },
    {
      path: "/creators/:creatorId([a-f0-9-]{36})?",
      name: "creators",
      component: Studio,
    },
    {
      path: "/collections/:collectionId([a-f0-9-]{36})",
      name: "issue",
      beforeEnter: (to) =>
        to.query.panel === "order"
          ? { name: "collection-edit", params: to.params, replace: true }
          : true,
      component: Studio,
    },
    {
      path: "/collections/:collectionId([a-f0-9-]{36})/edit",
      name: "collection-edit",
      component: () => import("../../views/CollectionEdit.vue"),
    },
    {
      path: "/shared/:collectionId([a-f0-9-]{36})?",
      name: "shared",
      component: Studio,
    },
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});
