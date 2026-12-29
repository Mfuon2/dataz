import { describe, expect, it } from "vitest";
import {
  buildMcpCherryStudioConfig,
  buildMcpCodexConfig,
  buildMcpDeepSeekHarnessConfig,
  buildMcpHttpAntigravityConfig,
  buildMcpHttpClaudeConfig,
  buildMcpHttpClientConfig,
  buildMcpHttpCursorConfig,
  buildMcpHttpGenericConfig,
  buildMcpHttpOpenCodeConfig,
  buildMcpHttpVsCodeConfig,
  buildMcpHttpWindsurfConfig,
  buildMcpJsonConfig,
  buildMcpOpenCodeConfig,
  buildMcpPiConfig,
  buildMcpQoderConfig,
  buildMcpTraeConfig,
  buildMcpVsCodeConfig,
  buildMcpWorkBuddyConfig,
  buildMcpAntigravityConfig,
  MCP_HTTP_CLIENT_TABS,
  MCP_HTTP_TOKEN_ENV_VAR,
  MCP_HTTP_TOKEN_PLACEHOLDER,
  MCP_HTTP_VSCODE_TOKEN_INPUT_ID,
  mcpWebBackendUrl,
  mcpProfileEnv,
  preferMcpNativeLaunch,
} from "@/lib/mcp/mcpConfigTemplates";

describe("MCP config templates", () => {
  it("shares only the profile policy and data directory with local clients", () => {
    expect(mcpProfileEnv(null)).toBeUndefined();
    expect(mcpProfileEnv({ data_dir: "/legacy" })).toEqual({ DATAZ_DATA_DIR: "/legacy" });
    expect(mcpProfileEnv({ local_key_policy: "platform" })).toEqual({ DATAZ_LOCAL_KEY_POLICY: "platform" });
    const env = mcpProfileEnv({ data_dir: "/portable", local_key_policy: "managed" });
    expect(env).toEqual({ DATAZ_DATA_DIR: "/portable", DATAZ_LOCAL_KEY_POLICY: "managed" });
    expect(buildMcpJsonConfig({ command: "dataz-mcp", env })).toContain("DATAZ_LOCAL_KEY_POLICY");
  });
  it.each(["/Users/Dataz User/.dataz/bin/dataz-mcp", "/home/dbx/.dataz/bin/dataz-mcp", "C:\\Users\\Dataz User\\.dataz\\bin\\dataz-mcp.exe"])("prefers native launch for every client: %s", (binary) => {
    const shim = { command: "node", args: ["/old/shim.js"], env: { DATAZ_DATA_DIR: "/custom/data" } };
    const native = preferMcpNativeLaunch(shim, binary);
    expect(native).toEqual({ command: binary, env: shim.env });
    for (const builder of [buildMcpJsonConfig, buildMcpTraeConfig, buildMcpQoderConfig, buildMcpVsCodeConfig, buildMcpCherryStudioConfig, buildMcpCodexConfig, buildMcpDeepSeekHarnessConfig, buildMcpOpenCodeConfig, buildMcpPiConfig, buildMcpWorkBuddyConfig, buildMcpAntigravityConfig]) {
      const result = builder(native);
      expect(result).toContain(JSON.stringify(binary));
      expect(result).toContain("DATAZ_DATA_DIR");
      expect(result).not.toContain("shim.js");
    }
    expect(preferMcpNativeLaunch(shim)).toBe(shim);
    expect(preferMcpNativeLaunch(shim, "")).toBe(shim);
    expect(preferMcpNativeLaunch()).toBeUndefined();
  });

  it("builds the standard mcpServers JSON used by Claude, Cursor, TRAE, and Windsurf", () => {
    const config = JSON.parse(buildMcpJsonConfig());

    expect(config).toEqual({
      mcpServers: {
        dataz: {
          command: "dataz-mcp-server",
        },
      },
    });
  });

  it("preserves the standard mcpServers launch config for ZCode full configuration", () => {
    const launch = {
      command: "node",
      args: ["C:\\dbx\\mcp\\dist\\index.js"],
      env: { DATAZ_DATA_DIR: "D:\\Dataz Data" },
    };
    const config = JSON.parse(buildMcpJsonConfig(launch));

    expect(config).toEqual({ mcpServers: { dataz: launch } });
    expect(config).not.toHaveProperty("mcp");
  });

  it("builds the standard mcpServers JSON used by the Pi agent", () => {
    expect(JSON.parse(buildMcpPiConfig())).toEqual({
      mcpServers: {
        dataz: {
          command: "dataz-mcp-server",
        },
      },
    });
    expect(buildMcpPiConfig({ command: "npx", args: ["-y", "@dataz-app/mcp-server"] })).toContain('"npx"');
  });

  it("builds the standard mcpServers JSON used by WorkBuddy", () => {
    const launch = { command: "dataz-mcp-server", env: { DATAZ_DATA_DIR: "D:\\Dataz Data" } };

    expect(JSON.parse(buildMcpWorkBuddyConfig(launch))).toEqual({
      mcpServers: {
        dataz: launch,
      },
    });
  });

  it("builds the standard mcpServers JSON used by Antigravity", () => {
    const launch = { command: "dataz-mcp-server", env: { DATAZ_DATA_DIR: "D:\\Dataz Data" } };

    expect(JSON.parse(buildMcpAntigravityConfig(launch))).toEqual({
      mcpServers: {
        dataz: launch,
      },
    });
  });

  it("builds standard JSON configs with a direct node launch command", () => {
    const config = JSON.parse(buildMcpJsonConfig({ command: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\Users\\zhiyo\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-server\\dist\\index.js"] }));

    expect(config).toEqual({
      mcpServers: {
        dataz: {
          command: "C:\\Program Files\\nodejs\\node.exe",
          args: ["C:\\Users\\zhiyo\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-server\\dist\\index.js"],
        },
      },
    });
  });

  it("uses the native binary for TRAE when Windows Node lives under Program Files", () => {
    const nodeLaunch = {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\Users\\supervisor\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-server\\bin\\dataz-mcp-server.js"],
      env: { DATAZ_DATA_DIR: "D:\\GreenSoft\\Dataz\\data" },
    };
    const nativeBinPath = "C:\\Users\\supervisor\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-win32-x64\\bin\\dataz-mcp.exe";

    expect(JSON.parse(buildMcpTraeConfig(nodeLaunch, nativeBinPath))).toEqual({
      mcpServers: { dataz: { command: nativeBinPath, env: nodeLaunch.env } },
    });
    expect(JSON.parse(buildMcpTraeConfig(nodeLaunch))).toEqual({
      mcpServers: { dataz: nodeLaunch },
    });
  });

  it("builds the Qoder config with the same launch shape as TRAE", () => {
    const launch = {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\dbx\\mcp\\dist\\index.js"],
      env: { DATAZ_DATA_DIR: "D:\\Dataz Data" },
    };
    const nativeBinPath = "C:\\Users\\supervisor\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-win32-x64\\bin\\dataz-mcp.exe";

    expect(JSON.parse(buildMcpQoderConfig(launch, nativeBinPath))).toEqual({
      mcpServers: { dataz: { command: nativeBinPath, env: launch.env } },
    });
  });

  it("includes Web runtime settings without restoring permission environment variables", () => {
    const launch = {
      command: "dataz-mcp-server",
      env: {
        DATAZ_WEB_URL: "https://dataz.example.com/tools/dbx",
        DATAZ_WEB_PASSWORD: "your-web-login-password",
      },
    };

    expect(JSON.parse(buildMcpJsonConfig(launch))).toEqual({
      mcpServers: { dataz: { command: "dataz-mcp-server", env: launch.env } },
    });
    expect(buildMcpCodexConfig(launch)).toContain('[mcp_servers.dataz.env]\nDATAZ_WEB_URL = "https://dataz.example.com/tools/dbx"');
    expect(JSON.parse(buildMcpOpenCodeConfig(launch)).mcp.dataz.environment).toEqual(launch.env);
    expect(buildMcpJsonConfig(launch)).not.toContain("DATAZ_MCP_ALLOW_WRITES");
  });

  it("includes the portable Dataz data directory in JSON and Codex configs", () => {
    const launch = {
      command: "dataz-mcp-server",
      env: { DATAZ_DATA_DIR: "D:\\GreenSoft\\Dataz\\data" },
    };

    expect(JSON.parse(buildMcpJsonConfig(launch)).mcpServers.dataz.env).toEqual(launch.env);
    expect(buildMcpCodexConfig(launch)).toContain('DATAZ_DATA_DIR = "D:\\\\GreenSoft\\\\Dataz\\\\data"');
  });

  it("keeps a deployed Web base path in DATAZ_WEB_URL", () => {
    expect(mcpWebBackendUrl("https://dataz.example.com", "/tools/dbx/api")).toBe("https://dataz.example.com/tools/dbx");
  });

  it("builds VS Code MCP config with the servers root and no policy environment", () => {
    const config = JSON.parse(buildMcpVsCodeConfig());

    expect(config).toEqual({
      servers: {
        dataz: {
          type: "stdio",
          command: "dataz-mcp-server",
        },
      },
    });
  });

  it("builds VS Code config with a direct node launch command", () => {
    const config = JSON.parse(buildMcpVsCodeConfig({ command: "node", args: ["C:\\dbx\\mcp\\dist\\index.js"] }));

    expect(config).toEqual({
      servers: {
        dataz: {
          type: "stdio",
          command: "node",
          args: ["C:\\dbx\\mcp\\dist\\index.js"],
        },
      },
    });
  });

  it("builds the Cherry Studio stdio configuration", () => {
    const config = JSON.parse(
      buildMcpCherryStudioConfig({
        command: "/opt/homebrew/bin/node",
        args: ["/opt/dbx/mcp-server/dist/index.js"],
        env: { DATAZ_WEB_URL: "https://dataz.example.com" },
      }),
    );

    expect(config).toEqual({
      mcpServers: {
        dataz: {
          name: "dataz",
          description: "",
          baseUrl: "",
          command: "/opt/homebrew/bin/node",
          args: ["/opt/dbx/mcp-server/dist/index.js"],
          env: { DATAZ_WEB_URL: "https://dataz.example.com" },
          isActive: true,
          type: "stdio",
        },
      },
    });
  });

  it("builds Codex TOML config without policy environment", () => {
    expect(buildMcpCodexConfig()).toBe(["[mcp_servers.dataz]", 'command = "dataz-mcp-server"'].join("\n"));
  });

  it("builds Codex TOML config with a direct node launch command", () => {
    expect(buildMcpCodexConfig({ command: "node", args: ["C:\\dbx\\mcp\\dist\\index.js"] })).toBe(["[mcp_servers.dataz]", 'command = "node"', 'args = ["C:\\\\dbx\\\\mcp\\\\dist\\\\index.js"]'].join("\n"));
  });

  it("builds the DeepSeek Harness Cordis insert patch", () => {
    expect(buildMcpDeepSeekHarnessConfig()).toBe(["- insert:", "    - id: mcp-dataz", "      name: '@deepseek-ai/dsh-mcp-client'", "      config:", "        serverName: dataz", "        transport: stdio", '        command: "dataz-mcp-server"'].join("\n"));
  });

  it("includes launch arguments and explicit environment in the DeepSeek Harness patch", () => {
    expect(
      buildMcpDeepSeekHarnessConfig({
        command: "C:\\Program Files\\nodejs\\node.exe",
        args: ["C:\\Users\\zhiyo\\AppData\\Roaming\\npm\\node_modules\\@dataz-app\\mcp-server\\dist\\index.js"],
        env: { DATAZ_DATA_DIR: "D:\\Dataz Data" },
      }),
    ).toContain(['        command: "C:\\\\Program Files\\\\nodejs\\\\node.exe"', '        args: ["C:\\\\Users\\\\zhiyo\\\\AppData\\\\Roaming\\\\npm\\\\node_modules\\\\@dataz-app\\\\mcp-server\\\\dist\\\\index.js"]', "        env:", '          "DATAZ_DATA_DIR": "D:\\\\Dataz Data"'].join("\n"));
  });

  it("builds OpenCode config without policy environment", () => {
    const config = JSON.parse(buildMcpOpenCodeConfig());

    expect(config).toEqual({
      mcp: {
        dataz: {
          type: "local",
          command: ["dataz-mcp-server"],
        },
      },
    });
  });

  it("builds OpenCode config with a direct node launch command", () => {
    const config = JSON.parse(buildMcpOpenCodeConfig({ command: "node", args: ["C:\\dbx\\mcp\\dist\\index.js"] }));

    expect(config).toEqual({
      mcp: {
        dataz: {
          type: "local",
          command: ["node", "C:\\dbx\\mcp\\dist\\index.js"],
        },
      },
    });
  });
});

describe("MCP Streamable HTTP config templates", () => {
  const httpConfig = {
    endpoint: "http://127.0.0.1:5225/mcp",
    accessToken: "secret-token-123",
  };

  it("uses native env-var or secret input references for clients that support them without embedding plaintext tokens", () => {
    const claude = JSON.parse(buildMcpHttpClaudeConfig(httpConfig));
    expect(claude).toEqual({
      mcpServers: {
        dataz: {
          type: "http",
          url: httpConfig.endpoint,
          headers: { Authorization: `Bearer \${${MCP_HTTP_TOKEN_ENV_VAR}}` },
        },
      },
    });
    expect(JSON.stringify(claude)).not.toContain(httpConfig.accessToken);

    const cursor = JSON.parse(buildMcpHttpCursorConfig(httpConfig));
    expect(cursor).toEqual({
      mcpServers: {
        dataz: {
          url: httpConfig.endpoint,
          headers: { Authorization: `Bearer \${env:${MCP_HTTP_TOKEN_ENV_VAR}}` },
        },
      },
    });
    expect(JSON.stringify(cursor)).not.toContain(httpConfig.accessToken);

    const vscode = JSON.parse(buildMcpHttpVsCodeConfig(httpConfig));
    expect(vscode).toEqual({
      inputs: [
        {
          type: "promptString",
          id: MCP_HTTP_VSCODE_TOKEN_INPUT_ID,
          description: "dataz MCP Bearer Token",
          password: true,
        },
      ],
      servers: {
        dataz: {
          type: "http",
          url: httpConfig.endpoint,
          headers: { Authorization: `Bearer \${input:${MCP_HTTP_VSCODE_TOKEN_INPUT_ID}}` },
        },
      },
    });
    expect(JSON.stringify(vscode)).not.toContain(httpConfig.accessToken);

    const windsurf = JSON.parse(buildMcpHttpWindsurfConfig(httpConfig));
    expect(windsurf).toEqual({
      mcpServers: {
        dataz: {
          serverUrl: httpConfig.endpoint,
          headers: { Authorization: `Bearer \${env:${MCP_HTTP_TOKEN_ENV_VAR}}` },
        },
      },
    });
    expect(JSON.stringify(windsurf)).not.toContain(httpConfig.accessToken);

    const opencode = JSON.parse(buildMcpHttpOpenCodeConfig(httpConfig));
    expect(opencode).toEqual({
      mcp: {
        dataz: {
          type: "remote",
          url: httpConfig.endpoint,
          headers: { Authorization: `Bearer {env:${MCP_HTTP_TOKEN_ENV_VAR}}` },
        },
      },
    });
    expect(JSON.stringify(opencode)).not.toContain(httpConfig.accessToken);
  });

  it("builds Antigravity and Generic Streamable HTTP configs with the literal token when available", () => {
    const antigravity = JSON.parse(buildMcpHttpAntigravityConfig(httpConfig));
    expect(antigravity).toEqual({
      mcpServers: {
        dataz: {
          serverUrl: "http://127.0.0.1:5225/mcp",
          headers: {
            Authorization: "Bearer secret-token-123",
          },
        },
      },
    });
    expect(antigravity.mcpServers.dataz).not.toHaveProperty("type");
    expect(buildMcpHttpClientConfig("antigravity", httpConfig)).toBe(buildMcpHttpAntigravityConfig(httpConfig));

    expect(JSON.parse(buildMcpHttpGenericConfig(httpConfig))).toEqual({
      type: "http",
      url: httpConfig.endpoint,
      headers: { Authorization: `Bearer ${httpConfig.accessToken}` },
    });
  });

  it("falls back to a placeholder token when the deployment does not expose accessToken", () => {
    for (const token of [undefined, null, "", "   "]) {
      const config = { endpoint: "https://dataz.example.com/mcp", accessToken: token };

      expect(JSON.parse(buildMcpHttpAntigravityConfig(config))).toEqual({
        mcpServers: {
          dataz: {
            serverUrl: "https://dataz.example.com/mcp",
            headers: {
              Authorization: `Bearer ${MCP_HTTP_TOKEN_PLACEHOLDER}`,
            },
          },
        },
      });

      expect(JSON.parse(buildMcpHttpGenericConfig(config))).toEqual({
        type: "http",
        url: "https://dataz.example.com/mcp",
        headers: {
          Authorization: `Bearer ${MCP_HTTP_TOKEN_PLACEHOLDER}`,
        },
      });
    }
  });

  it("dispatches every registered HTTP client tab as valid JSON containing the endpoint and Bearer header", () => {
    for (const option of MCP_HTTP_CLIENT_TABS) {
      const rendered = buildMcpHttpClientConfig(option.value, { endpoint: httpConfig.endpoint });
      expect(rendered).toContain(httpConfig.endpoint);
      expect(rendered).toContain("Bearer ");
      expect(() => JSON.parse(rendered)).not.toThrow();
    }
  });
});
