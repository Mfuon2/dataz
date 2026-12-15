# dataz

**开源数据库 IDE，用于编写 SQL、浏览数据库结构和处理数据。**

[English](README.md) · [版本发布](https://github.com/Mfuon2/dataz/releases) · [快速开始](docs/content/docs/getting-started.cn.mdx) · [问题反馈](https://github.com/Mfuon2/dataz/issues)

## 主要功能

- 使用数据库对象补全、格式化和查询历史，编写 SQL 并执行选中的语句。
- 浏览表、视图、索引和关联关系，绘制 ER 图，比较数据库结构。
- 在数据表格中筛选、排序、编辑及预览 SQL，并导入或导出数据。
- 连接 PostgreSQL、MySQL、SQLite、SQL Server、Oracle、MongoDB、Redis 等[数据库和服务](docs/content/docs/databases.cn.mdx)。
- 通过 [CLI](docs/content/docs/cli.cn.mdx) 自动化任务，或通过 [MCP](docs/content/docs/mcp.cn.mdx) 为 AI 客户端配置数据库访问权限。

## 快速开始

从 [dataz Releases](https://github.com/Mfuon2/dataz/releases) 获取 macOS、Windows 或 Linux 的桌面安装包。安装后，打开本地 SQLite 文件或创建数据库连接，再进入查询编辑器。首次启动默认使用英文，可在设置中切换语言。

也可以使用 Docker Compose 运行 Web 版。

```sh
docker compose -f deploy/docker-compose.yml up -d --build
```

浏览器访问 <http://localhost:4224>。对外提供服务前，请在 Compose 配置中设置自己的登录密码。更换容器时，请保留包含配置数据库和加密密钥的 `/app/data` 数据卷。详见 [Web 配置与 API](docs/content/docs/web-api.cn.mdx)。

## 从源码运行

使用 Node.js 22、pnpm 10.34.7 和 Rust 1.88 或更高版本。各平台的系统依赖见[开发指南](docs/content/docs/contributing.cn.mdx)。

```sh
git clone https://github.com/Mfuon2/dataz.git
cd dataz
pnpm install --frozen-lockfile
pnpm dev:tauri
```

执行 `pnpm tauri build` 构建桌面安装包。开发 Web 版时，在两个终端中分别运行 `pnpm dev:backend` 和 `pnpm dev:web`。

## 从旧版迁移

在旧版应用中导出本地备份，再从 dataz 的 **设置 → 备份** 导入。未包含在备份中的凭据需要重新输入。请从 **设置 → MCP** 为客户端生成新配置。

dataz 的应用标识为 `com.dataz.app`，配置数据库为 `dataz.db`，链接使用 `dataz://`。新生成的备份、查询归档和插件包扩展名依次为 `.datazbackup`、`.datazresults` 和 `.datazp`。导入功能兼容原有扩展名。

## 贡献和许可

参阅[贡献指南](CONTRIBUTING.zh-CN.md)和[安全政策](SECURITY.md)。项目采用 [Apache 2.0](LICENSE) 许可，上游和第三方署名见 [NOTICE](NOTICE)。
