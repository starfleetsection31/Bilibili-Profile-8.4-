# Bilibili 杜比视界与杜比全景声增强 (Edge MediaFoundation)

面向 Microsoft Edge（MediaFoundation 管线）的 Bilibili 篡改猴（Tampermonkey）用户脚本，用于还原杜比视界 Profile 8.4 动态元数据、免 Safari UA 解锁杜比全景声并规避 MediaFoundation 播放异常。

## 核心机制

- **定向 UA 识别（杜比全景声）**：覆写 `navigator.userAgent` 访问器，仅在调用栈命中 `isEC3DolbyATMOSTypeSupported` 或 `getEdgeInfo` 时注入 `Edge/18.18362 `，规避 B 站前端仅匹配旧版 `edge/` 标识的问题；其余脚本保持原生 Edge UA，不影响页面 UI 与浏览器识别。
- **WebGL 视频纹理防护**：拦截 `WebGLRenderingContext` / `WebGL2RenderingContext` 中传入 `HTMLVideoElement` 的 `texImage2D`、`texSubImage2D`、`texImage3D`、`texSubImage3D` 调用，按纹理对象 `WeakSet` 去重并在首次绑定时上传 `1×1` 占位像素，规避 MediaFoundation 模式下的渲染进程崩溃。
- **拦截降级探测**：包装 `MediaSource.isTypeSupported`，仅对不含 `width=` 参数的 `hev1.2.4.L120.90` 探测返回 `false`，阻止播放器将 Profile 8/9 轨道降级为普通 HEVC。
- **Profile 8.4 元数据预检与还原**：拦截 `__playinfo__`、`XMLHttpRequest` 与 `fetch` 的 `playurl` 响应，对画质 `126` 轨道发起初始化分片 Range 请求解析 `dvvC` / `dvcC` 盒；仅当 `rpu === 1` 且 Profile 为 `8` 或 `5` 时将 `hvc1` / `hev1` 改写为 `dvh1` / `dvhe`，无杜比元数据的 HLG 轨道原样放行。探测结果仅缓存于页面内存 `Map`。
- **按需快进恢复**：以事件捕获方式按需绑定视频元素，平时无后台定时器；仅在 `seeking` / `seeked` 后短暂监测播放冻结并执行两级无感重对齐恢复。

## 运行环境

- **操作系统**：Windows 10 / 11（系统已开启 HDR，且已安装 Microsoft Store 的 **HEVC 视频扩展** 与 **杜比视界扩展**）
- **浏览器与扩展**：Microsoft Edge + Tampermonkey（无需第三方 UA 伪装扩展）
- **生效页面**：
  - `https://www.bilibili.com/video/*`
  - `https://www.bilibili.com/bangumi/play/*`
  - `https://www.bilibili.com/festival/*`
  - `https://www.bilibili.com/list/*`

## Edge 启动参数配置

播放 B 站清流杜比视界需在 Edge 快捷方式中添加启动参数（仅使用杜比全景声可跳过本节）。

1. 右键 Edge 快捷方式 -> **属性** -> **快捷方式** -> **目标（T）**，在原有路径末尾追加一个英文空格及以下参数：

   ```text
   --enable-features=MediaFoundationClearPlayback
   ```

   完整目标示例：

   ```text
   "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --enable-features=MediaFoundationClearPlayback
   ```

   若较旧版本 Edge 无法启用杜比视界，改用完整参数：

   ```text
   --enable-features=MediaFoundationClearPlayback,PlatformEncryptedDolbyVision,AllowClearDolbyVisionInMseWhenPlatformEncryptedDvEnabled
   ```

2. 完全结束所有后台 `msedge.exe` 进程（建议于 `edge://settings/system` 关闭「启动增强」及「关闭 Microsoft Edge 后继续运行后台扩展和应用」），随后通过该快捷方式启动。
3. 访问 `edge://version`，在「命令行」中确认包含上述参数即生效。

## 安装

1. 在 Microsoft Edge 中安装并启用 **Tampermonkey**。
2. 点击以下链接并确认安装：
   - [点击安装脚本](https://raw.githubusercontent.com/starfleetsection31/Bilibili-Profile-8.4-/master/bilibili-dv84-edge-fix.user.js)

## 配合「哔哩哔哩自动画质」脚本使用

若同时启用**哔哩哔哩自动画质**脚本，需在其 **解锁设置** 中取消勾选以下三项，避免与本脚本的定向 UA 及原生 HDR / PlayReady 能力探测冲突：

- `UA 修改`（不勾选）
- `HDR 修改`（不勾选）
- `标记解锁`（不勾选）

## 调试与说明

- **运行日志**：打开开发者工具（`F12`）Console，筛选 `[Bili-Dolby v3.0.2]`。
- **缓存行为**：分片探测缓存仅驻留于当前页面内存，刷新页面即重新探测。
- **首次切换原生 Edge UA**：由 Safari UA 切回原生 Edge UA 后，首次打开 Profile 5 视频若未立即出现 `126` 选项，刷新一次页面待 PlayReady 能力探测写入缓存即可。
