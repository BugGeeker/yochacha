# 云端相册

六秒无声循环。用私匣的角色 GLB 做骨骼、表情和着色，背景、小星星和相纸用 Canvas 绘制。24 fps 共 144 帧，循环边界的第 144 帧与起点逐像素一致，输出不重复末帧。

正式登录页使用[右侧视频](../../apps/web/src/features/account/login-album.mp4)和[静态封面](../../apps/web/src/features/account/login-album.webp)。网页不加载 GLB 或 Three.js。

## 生成本地预览

下面的命令生成 `previews/login/`，不会覆盖正式素材。打开 `/demo.html` 查看演示。桌面预览使用实际构建页面的静态副本，表单不可交互。窄窗口显示整页录像，正式页面在宽度不超过 870 像素时不加载右侧素材。

在 character-studio 目录执行。渲染依赖已安装的 Chrome、FFmpeg 以及项目 npm 依赖。生成页面需要 apps/web/dist 已存在。

```sh
node login-demo/layout.mjs
bash login-demo/encode.sh
bash login-demo/page-video.sh
node_modules/.bin/vite preview --host 127.0.0.1 --port 5199 --strictPort --outDir previews/login
```
