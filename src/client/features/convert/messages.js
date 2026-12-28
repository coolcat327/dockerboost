const zh = {
  tab: '转换', kicker: 'docker run ↔ docker compose', title: '命令与配置互转', copy: '复制全部',
  description: '在任一侧输入，另一侧自动生成。仅在浏览器内转换，不上传或执行命令。使用前请核对结果。',
  ready: '转换完成', working: '正在转换…',
  variablesRun: '美元符号按字面保留，变量未展开。', host: 'host 网络模式已省略端口映射。', external: '请核对项目名、外部网络和命名卷。',
  lifecycle: '按需使用 docker compose up -d 或 docker compose run --rm。', orchestration: '部分服务字段未转换，请核对编排配置。', review: '生成的命令默认在后台运行。',
  errors: { load: '转换组件加载失败，请刷新重试。', size: '输入不能超过 64 KiB。', shell: '请检查引号，移除管道、重定向、通配符或命令替换。', run: '请输入一条 docker run 命令，支持反斜杠续行。', image: '每个服务都需要有效的镜像名。', compose: '请在 services 下定义服务。', services: '最多转换 100 个服务。', variables: '请先用 docker compose config 展开变量。', option: '请移除不支持的参数或重复的网络选项。', short: '端口和挂载请使用短格式，例如 -p 8080:80 和 -v data:/data。', fallback: '请检查命令、参数或 YAML 格式。' }
};
const en = {
  tab: 'Convert', kicker: 'docker run ↔ docker compose', title: 'Convert commands and configurations', copy: 'Copy all',
  description: 'Edit either side to convert locally. Nothing is uploaded or executed. Review the result before use.',
  ready: 'Conversion complete', working: 'Converting…',
  variablesRun: 'Dollar signs are literal. Variables were not expanded.', host: 'Host networking omits published ports.', external: 'Check the project name, external networks and named volumes.',
  lifecycle: 'Use docker compose up -d or docker compose run --rm as needed.', orchestration: 'Some service fields were omitted. Review orchestration settings.', review: 'Generated commands run in the background.',
  errors: { load: 'Reload the page to retry loading the converter.', size: 'Input exceeds 64 KiB.', shell: 'Check quotes and remove pipes, redirects, globs or command substitution.', run: 'Enter one docker run command. Backslash continuations are supported.', image: 'Each service needs a valid image.', compose: 'Define at least one service under services.', services: 'Convert up to 100 services.', variables: 'Expand variables with docker compose config first.', option: 'Remove unsupported flags or repeated network options.', short: 'Use short port and volume syntax, e.g. -p 8080:80 and -v data:/data.', fallback: 'Check command, arguments or YAML syntax.' }
};
export const messages = { 'zh-CN': zh, en };
