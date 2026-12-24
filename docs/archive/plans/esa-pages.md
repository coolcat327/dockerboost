# ESA Pages 平台适配

## 范围与实施

- 在保留 Cloudflare Workers、EdgeOne Pages、API 契约和下载任务生命周期的前提下接入阿里云函数和 Pages；选择静态资源 + V8 边缘函数而非 Region 云函数。
- 新增 `esa.jsonc` 和 `src/api/platforms/esa.ts`，复用 `createApiApp`，处理 ESA 环境变量参数差异、静态绑定及响应头。函数优先覆盖完整路径，不启用导航静态回退，Registry 请求保持原有流式转发，不在服务端组装 TAR。
- `package.json` 增加本地调试、测试环境和生产发布脚本，复用静态资源构建；CLI 安装暂独立于项目锁文件，现有 Actions 不变，可通过 ESA Git 集成或 CLI 发布。
- 官方配置、API 与配额参考集中在 [平台开发与部署](../../deployment.md#阿里云-esa-pages-开发与部署)，三平台源码依赖方向见 [系统架构](../../architecture.md)。主站操作、前置条件与归档输出未改变，原架构 GIF 中 Cloudflare / EdgeOne 示例仍然准确，不重新渲染。

## 验证记录（2026-12-24）

- `pnpm run validate` 通过：TypeScript 与架构检查通过，306 项测试全部通过（含 4 项 ESA 路由、绑定、静态资源和流式 Range 测试），生产构建通过；浏览器脚本 4/5、启动脚本 3/4。
- 工作区位于 `feat/esa`，未提交或发布；`git diff --check` 通过。
- npm 网络访问被沙箱拒绝，未安装或运行 ESA CLI（未重新安装项目依赖，使用现有依赖执行验证）。未登录账号、发布测试/生产环境或更改 DNS。需在真实平台验证子请求配额、完整 Registry 鉴权和长时间大文件流、HTTP gzip/Range/HEAD、取消、海外回源与静态资源响应头后再上线。
