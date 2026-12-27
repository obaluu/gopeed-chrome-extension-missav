# MissAV → Gopeed（Chrome MV3 扩展）

在浏览器里解析 missav.ws 页面中的 m3u8，通过 **远程 Gopeed** 下载并合并为单个 MP4。

## 安装

1. 把 `gopeed-chrome-extension-missav/` 整个目录放到任意位置（勿改文件名）。
2. Chrome 打开 `chrome://extensions` → 右上角打开「开发者模式」。
3. 点击「加载已解压的扩展程序」→ 选择该目录。
4. 图标出现在工具栏。

## 使用

- 方式一：打开 missav.ws 视频页 → 点击扩展图标 → 自动提取并发送。
- 方式二：在视频页/资源上右键 → 「用 Gopeed 下载此视频」。
- 方式三：直接粘贴 m3u8/视频 URL 到弹窗发送（无 Referer 自动用 missav.ws）。

## 前置：远程 Gopeed 开启 REST API

1. 打开 Gopeed（Web/桌面均可）→ 设置 → API → 启用 REST API，记录 API Token。
2. 通信协议必须为 **TCP**（默认 9999 HTTP）。
3. 扩展选项页（右键扩展图标 → 选项）中填写：
   - 服务器地址：`http://<gopeed主机>:9999`
   - API Token：与 Gopeed 设置一致
   - 可选：CDN Cookie（跨站请求时附带）、默认 Referer、视频质量（清晰度）


## 文件

| 文件 | 作用 |
|---|---|
| manifest.json | MV3 声明（权限/图标/选项页） |
| background.js | Service Worker：设置管理、消息路由、Gopeed REST API 调用 |
| inpage.js | 注入页面 MAIN world：m3u8 提取 + 候选探测 |
| shared.js | 公共纯函数（URL 规范化、HLS 头、文件名、域名族） |
| popup.html/js | 工具栏面板：一键发送 + 状态显示 |
| options.html/js | 选项页：服务器/Token/Header 设置 |
| test.mjs | Node 单元测试（提取器各策略 + 辅助函数） |

