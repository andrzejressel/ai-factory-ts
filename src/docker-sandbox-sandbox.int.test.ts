import {sandboxStandardTests} from "@langchain/sandbox-standard-tests/vitest";
import {DockerSandboxSandbox} from "./docker-sandbox-sandbox";

sandboxStandardTests({
    name: "DockerSandbox",
    sequential: false,
    createSandbox: async (options) => {
        const sandbox = await DockerSandboxSandbox.create()
        for (const [key, value] of Object.entries(options?.initialFiles ?? {})) {
            await sandbox.write(key, value);
        }
        return sandbox;
    },
    closeSandbox: async (sandbox) => {
        await sandbox.close();
    },
    resolvePath: (name) => `/tmp/${name}`,
})
