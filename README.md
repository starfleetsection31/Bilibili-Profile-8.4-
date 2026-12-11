# Bilibili 杜比视界与杜比全景声增强 (Edge MediaFoundation)

面向 Microsoft Edge（MediaFoundation 管线）的 Bilibili 篡改猴（Tampermonkey）用户脚本，用于支持杜比视界 Profile 5 / Profile 8.4 播放、免全局 Safari UA 解锁杜比全景声，并修复切流失败与 MediaFoundation 播放异常。

[![点击安装脚本](https://img.shields.io/badge/%E7%82%B9%E5%87%BB%E5%AE%89%E8%A3%85%E8%84%9A%E6%9C%AC-v3.1.2-0078D4?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://raw.githubusercontent.com/starfleetsection31/Bilibili-Profile-8.4-/master/bilibili-dv84-edge-fix.user.js)

> 安装前需在 Microsoft Edge 中安装并启用 **Tampermonkey**，点击上方按钮即可自动弹出安装或更新确认页。播放清流杜比视界请先完成下方 [Edge 启动参数配置](#edge-启动参数配置)。

## 核心功能

* **定向 UA 识别**：覆写 `navigator.userAgent` 访问器，按调用栈精确分流——播放器能力模块 `getCurrentBrowserInfo`（排除 AV1 硬解与 WebCodecs 检测）返回 Safari UA，以绕过新版前端对 Profile 5 的屏蔽并统一缓存版本；全景声检测命中 `isEC3DolbyATMOSTypeSupported` 或 `getEdgeInfo` 时注入 `Edge/18.18362`；其余全站逻辑保持原生 Edge UA，不影响新版页面 UI。
* **Profile 8.4 动态元数据还原**：拦截 `__playinfo__`、`XMLHttpRequest` 与 `fetch` 的 `playurl` 响应，对画质 `126` 轨道发起初始化分片 Range 请求解析 `dvvC` / `dvcC` 盒；仅当 `rpu === 1` 且 Profile 为 `8` 或 `5` 时将 `hvc1` / `hev1` 改写为 `dvh1` / `dvhe`，无杜比元数据的 HLG 轨道原样放行。
* **降级探测与切流修复**：在 `MediaSource.isTypeSupported` 中拦截不含 `width=` 参数的 `hev1.2.4.L120.90` 降级探测，并在 HDR 环境下放行 `dvh1` / `dvhe` Profile 5/8；仅对 `canDashSeamless` 隐藏 `SourceBuffer.prototype.changeType`，保留常规清晰度无缝切流，仅在切入或切出杜比视界时重建 `MediaSource` 以避免 `NotSupportedError`。
* **启动缓存自愈**：在 `document-start` 时自动清理 `localStorage['bpcc_persisted']` 中已缓存的杜比视界不支持记录，防止命中 24 小时旧缓存。
* **WebGL 视频纹理防护**：拦截 `WebGLRenderingContext` / `WebGL2RenderingContext` 中传入 `HTMLVideoElement` 的纹理上传调用，首次绑定时以 `1×1` 占位像素替代，规避 MediaFoundation 模式下的渲染进程崩溃。
* **按需快进恢复**：事件捕获按需绑定视频元素，常态无后台定时器；仅在 `seeking` / `seeked` 后短暂监测播放冻结并执行两级微调恢复。

## 运行环境

* **操作系统**：Windows 10 / 11（系统开启 HDR，且已安装 Microsoft Store 的 **HEVC 视频扩展** 与 **杜比视界扩展**）
* **浏览器与扩展**：Microsoft Edge + Tampermonkey（无需第三方 UA 伪装扩展）
* **生效页面**：
  * `https://www.bilibili.com/video/*`
  * `https://www.bilibili.com/bangumi/play/*`
  * `https://www.bilibili.com/festival/*`
  * `https://www.bilibili.com/list/*`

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
2. 彻底结束所有后台 `msedge.exe` 进程（建议于 `edge://settings/system` 关闭「启动增强」及「关闭 Microsoft Edge 后继续运行后台扩展和应用」），随后通过该快捷方式启动。
3. 访问 `edge://version`，在「命令行」中确认包含上述参数即生效。

## 配合「哔哩哔哩自动画质」脚本使用

若同时启用 **哔哩哔哩自动画质** 脚本，需在其 **解锁设置** 中取消勾选以下三项，避免与本脚本的定向 UA 及能力探测冲突：

* `UA 修改`（不勾选）
* `HDR 修改`（不勾选）
* `标记解锁`（不勾选）

## 调试与排错

* **控制台日志**：在播放页按 `F12` 打开开发者工具，于 Console 中查看 `[Bili-Dolby v3.1.2]` 输出。
* **解码核查**：访问 `edge://media-internals` 可确认视频是否由 `MediaFoundationRenderer` 解码，且轨道显示 `dolby vision profile 5` / `profile 8` 与 `eac3`。
