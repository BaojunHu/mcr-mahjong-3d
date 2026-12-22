放弃小程序是务实的选择。iPhone 和 Android 双端 App 的技术路径很清晰：**用 Capacitor 把你的 Web 客户端打包成原生壳，服务端仍然跑 Node.js，双端共用同一套前端代码。**

### 推荐方案：Capacitor（WebView 壳）

你之前已经确定了“Node.js 服务端 + 浏览器客户端”的架构。Capacitor 的作用就是把浏览器客户端“装进”一个原生 App 容器里，不需要重写业务逻辑。

**为什么选 Capacitor 而不是其他方案**：
- 你现有的 Web 前端代码（HTML/CSS/JS）**零改动复用**，只需要把构建产物放到 Capacitor 指定的目录。
- 生态活跃，由 Ionic 团队持续维护，兼容绝大多数 Cordova 插件。
- 打包流程简单：`npx cap add android` / `npx cap add ios`，然后用 Android Studio / Xcode 打开原生项目编译即可。

**不推荐的方案**：
- **Flutter / React Native**：需要完全重写前端逻辑，你现有的 Web 资产复用率极低。
- **Tauri 2**：同样能打包移动端，但需要引入 Rust 工具链，对你的场景来说多了一层不必要的技术栈。
- **@flun/node-mobile-app**：可以把 Node.js 项目直接打包成 App，但它的定位是“把整个 Node 服务端塞进手机”，和你“一台设备当服务器、其他设备连过来”的局域网架构不匹配。

### 双端需要处理的权限与配置

#### iOS 端：本地网络权限是硬门槛

iOS 14+ 访问局域网设备（包括连接你跑在另一台设备上的 Node.js 服务端）需要用户授权“本地网络”权限。

**必须在 Info.plist 中配置**：
```xml
<key>NSLocalNetworkUsageDescription</key>
<string>需要访问本地网络以连接麻将服务器</string>
```

**关键坑点**：
- 用 Xcode 直接跑调试时，iOS 会自动授予权限，**你不会看到弹窗**。要测试真实的授权流程（弹窗、拒绝后的处理），必须通过 TestFlight 或 ad-hoc 分发安装。
- iOS 18 存在已知问题：关闭权限后卸载重装，权限开关可能失效，需要重启手机才能恢复。
- 如果你后续想在 App 内做“自动发现服务器”（mDNS/Bonjour），还需要额外申请 `com.apple.developer.networking.multicast`  entitlement，Apple 不会自动授予，需要手动申请。

#### Android 端：明文流量 + 本地网络权限

**明文流量**：Android 9+ 默认禁止未加密的 HTTP 连接。你的局域网 WebSocket 如果用的是 `ws://`（非 `wss://`），会被系统拦截。

需要在 `AndroidManifest.xml` 的 `<application>` 节点添加：
```xml
android:usesCleartextTraffic="true"
```
或者更精细地配置网络安全策略，只允许局域网 IP 段的明文流量。

**本地网络权限（Android 17 起强制）**：从 targetSdk 37（Android 17）开始，访问局域网需要运行时权限 `ACCESS_LOCAL_NETWORK`。如果你的 targetSdk 低于 37，目前可以暂时沿用 `INTERNET` 权限的隐式授权，但一旦升级 targetSdk 就必须显式申请。

### 服务端部署与“客户端即局域网服务器”模式

服务端可以由**一台客户端设备承载**：这台设备上的客户端负责开放端口、运行 Node.js 服务端（监听 `0.0.0.0:8080`），同时自己也作为玩家入局；其他玩家的 App 通过 `ws://<主机局域网IP>:8080` 连接。

- **主机客户端自己如何入局**：通过 `ws://127.0.0.1:8080` 连接本机服务，走与客机相同的 WebSocket 协议（`join_room` / `room_joined` 拿 `playerId + token`），不要在主机端绕过服务端直接修改牌局状态。
- **客机**：打开 App 后输入“主机局域网 IP:端口 / 房间号”，或扫描主机展示的二维码加入；原生客户端可额外使用 UDP 发现（浏览器不能发 UDP）。
- **纯 WebView 的能力边界**：Capacitor 的 WebView 不能直接监听 TCP 端口。“客户端开放端口”有两种落地方式：
  1. **伴随 Node 服务（推荐）**：同一台设备上运行 `service.md` 的 Node 进程（电脑直接 `node server.js`；Android 可用内嵌 Node 运行时 + 前台服务），主机客户端作为普通客户端连接 `127.0.0.1`。服务端、规则与快照逻辑零改动。
  2. **单 App 内嵌服务**：通过 Capacitor 原生插件或内嵌 Node 运行时启动 WebSocket 服务，需要额外原生工作（Android 前台服务 + WakeLock；iOS 进入后台会被挂起，只适合前台主持）。
- 端口回退、保活、权限、二维码与网络诊断等细节见 [game-3d-web.md](game-3d-web.md) 第 11.7 节。

### 起步顺序

1. **先把 Web 客户端在浏览器里跑通**（你之前已经在做的）。
2. **安装 Capacitor**：`npm install @capacitor/core @capacitor/cli`，`npx cap init`。
3. **添加双端平台**：`npx cap add android` 和 `npx cap add ios`。
4. **同步 Web 资源**：`npx cap sync`。
5. **配置权限**：iOS 加 `NSLocalNetworkUsageDescription`，Android 加 `usesCleartextTraffic`。
6. **用 Android Studio / Xcode 编译安装到真机测试**。

整个改造过程，Capacitor 官方文档和社区经验都指向 **1-2 个开发日**的量级。你的核心精力仍然应该放在国标麻将的番种计算和牌局逻辑上。