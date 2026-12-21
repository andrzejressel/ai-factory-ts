import {createDeepAgent, createFilesystemMiddleware} from "deepagents";
import {DockerSandboxSandbox} from "./docker-sandbox-sandbox.ts";

import * as z from "zod";
import {createAgent, providerStrategy, toolStrategy} from "langchain";


// System prompt to steer the agent to be an expert researcher
const researchInstructions = `You are generic agent.`;

const DirectoriesInfo = z.object({
    directories: z.array(z.string()).describe("List of directories in the root directory"),
    files: z.array(z.string()).describe("List of files in the root directory"),
});

const sandbox = await DockerSandboxSandbox.create()

const agent = createDeepAgent({
    model: "ollama:gpt-oss:20b",
    backend: sandbox,
    systemPrompt: researchInstructions
});

const result = await agent.invoke({
    messages: [{
        role: "user",
        content: "Get me list of all files and directories in root and root directories. Return them as a message - I will paste them into another LLM later."
    }],
});

await sandbox.close();

const agent2 = createAgent({
    model: "ollama:gpt-oss:20b",
    responseFormat: toolStrategy(DirectoriesInfo)
})

const result2 = await agent2.invoke({
    messages: [
        {role: "system", content: "Extract files and directories from following user message"},
        {role: "user", content: result.messages[result.messages.length - 1].content}
    ]
})


console.log(result2.structuredResponse);