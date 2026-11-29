# Bilibili 杜比视界 Profile 8.4 动态元数据修复 (Edge MediaFoundation)

针对 **Microsoft Edge** 配合 **MediaFoundation** 播放 B 站视频时的杜比视界（Dolby Vision）兼容性修复篡改猴（Tampermonkey）脚本。

## 工作原理

* **禁用无缝切流 `changeType`**：写入 `localStorage` 键值 `bilibili_player_change_type_disabled = '1'`，减少切流时触发 `NotSupportedError` 的概率。
* **拦截降级探测**：重写 `MediaSource.isTypeSupported`，拦截将 `dvh1.08.xx` 降级替换为 `hev1.2.4.L120.90` 的逻辑，保留原始杜比视界编码声明。
* **预检 `dvvC` / `dvcC` 盒并改写 Codec**：拦截 `__playinfo__`、`XMLHttpRequest` 与 `fetch` 的 `playurl` 响应，针对画质 `126` 轨道拉取 MP4 初始化分片范围请求解析盒结构；当检测到 `rpu === 1` 且 Profile 为 `8` 或 `5` 时，将 `hvc1`/`hev1` 还原为 `dvh1` 或 `dvhe`。
* **本地缓存与调试**：探测结果缓存在 `localStorage`（`bili_dv84_probe_cache_v2`），并在控制台输出 `[Bili-DV84 v2]` 日志，同时暴露 `window.__BILI_DV84_DEBUG__`。

## 适用范围

* **浏览器与扩展**：Microsoft Edge + Tampermonkey（篡改猴）
* **匹配页面**：
  * `https://www.bilibili.com/video/*`
  * `https://www.bilibili.com/bangumi/play/*`
  * `https://www.bilibili.com/festival/*`
  * `https://www.bilibili.com/list/*`

## 安装方法

1. 在 Microsoft Edge 中安装并启用 **Tampermonkey** 扩展。
2. 点击以下链接打开脚本原始文件，篡改猴会自动弹出安装确认页，点击“安装”即可：
   * [点击安装脚本]([https://raw.githubusercontent.com/starfleetsection31/Bilibili-Profile-8.4-/main/bilibili-dv84-edge-fix.user.js](https://github.com/starfleetsection31/Bilibili-Profile-8.4-/blob/master/bilibili-dv84-edge-fix.user.js))

## 排查与清理

* **查看运行日志**：在播放页打开浏览器开发者工具（`F12`）查看 Console 中的 `[Bili-DV84 v2]` 输出，或在控制台访问 `window.__BILI_DV84_DEBUG__`。
* **清除探测缓存**：如需重新探测视频分片，可在控制台执行：
  ```js
  localStorage.removeItem('bili_dv84_probe_cache_v2');
