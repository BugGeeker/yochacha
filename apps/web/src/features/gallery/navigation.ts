import { Bookmark, Images, UserRound, LayoutGrid, Users } from "@yochacha/ui";
export const links = [
  { title: "作品集", icon: Images, key: "collections" },
  { title: "创作者", icon: UserRound, key: "creators" },
  { title: "全部媒体", icon: LayoutGrid, key: "assets" },
  { title: "我的收藏", icon: Bookmark, key: "favorites" },
  { title: "与我共享", icon: Users, key: "shared" },
] as const;
