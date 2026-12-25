import {createDeepAgent} from "deepagents";
import {DockerSandboxSandbox} from "./docker-sandbox-sandbox.ts";
import {ChatOpenAI} from "@langchain/openai";

import * as z from "zod";
import {createAgent, toolStrategy} from "langchain";
import type {BaseLanguageModel} from "@langchain/core/language_models/base";
import * as readline from "node:readline";

// System prompt to steer the agent to be an expert researcher
const researchInstructions = `You are a headless coding agent running in sandboxed environment. You have access to a filesystem and can execute shell commands. Your task is to perform research and gather information as requested by the user. You should use the filesystem to store any relevant data you find, and you can execute shell commands to interact with the system. Please ensure that you follow best practices for security and efficiency while performing your tasks. The code is stored in /home/agent/workspace/code directory`;

// const DirectoriesInfo = z.object({
//     directories: z.array(z.string()).describe("List of directories in the root directory"),
//     files: z.array(z.string()).describe("List of files in the root directory"),
// });
//

async function getGitDiff(sandbox: DockerSandboxSandbox): Promise<string> {
    const commandResponse = await sandbox.execute("cd /home/agent/workspace/code && git diff");
    if (commandResponse.exitCode !== 0) {
        throw new Error(`Failed to get git diff. Exit code: ${commandResponse.exitCode}`);
    }
    return commandResponse.output;
}

async function cloneRepository(sandbox: DockerSandboxSandbox, repoUrl: string, targetDir: string): Promise<void> {
    const commandResponse = await sandbox.execute(`git clone ${repoUrl} ${targetDir}`);
    if (commandResponse.exitCode !== 0) {
        throw new Error(`Failed to clone repository. Exit code: ${commandResponse.exitCode}`);
    }
}

async function generateCommitInformation(model: BaseLanguageModel, gitDiff: string): Promise<{ commitTitle: string; commitMessage: string, branchName: string }> {
    const zodSchema = z.object({
        commitTitle: z.string().describe("A concise and descriptive title for the commit."),
        commitMessage: z.string().describe("A detailed message explaining the changes made in the commit."),
        branchName: z.string().describe("The name of the branch to which the commit should be applied."),
    });
    
    const agent = createAgent({
        model: model,
        responseFormat: toolStrategy(zodSchema),
        systemPrompt: `You are a headless coding agent. Your task is to generate a commit title and message based on the provided git diff. Please ensure that the commit title is concise and descriptive, and the commit message provides sufficient detail about the changes made.`,
    });
    
    const result = await agent.invoke({
        messages: [
            {
                role: "user",
                content: `Here is the git diff:\n\n${gitDiff}\n\nPlease provide a commit title, message, and branch name.`,
            },
        ],
    });
    
    console.log("Generated commit information:", result.structuredResponse)

    if (result.structuredResponse === undefined) {
        console.error("Messages from agent:", result.messages);
        throw new Error("Failed to generate commit information. The structured response is undefined.");
    }
    
    return result.structuredResponse
}

console.log("Obtaining user message...");
const userMessage = await new Promise<string>((resolve) => {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    const lines: string[] = [];

    console.log("Enter your message (type '.send' on a new line to submit, or Ctrl+C to cancel):");
    console.log("Note: Shift+Enter is not distinguishable from Enter in standard terminals; use '.send' to submit.");

    const promptLine = () => {
        rl.question("> ", (answer) => {
            if (answer === ".send") {
                rl.close();
                resolve(lines.join("\n"));
            } else {
                lines.push(answer);
                promptLine();
            }
        });
    };

    promptLine();
});

console.log("Creating sandbox...");
const sandbox = await DockerSandboxSandbox.create({
    kit: "docker.io/lohn/sbx-kit-nodejs:1.0.1"
});
console.log("Sandbox created. Starting agent...");

try {

    // const llmWithCustomURL = new ChatOpenAI({
    //     model: "gpt-oss:20b",
    //     configuration: {
    //         apiKey: "ollama",
    //         baseURL: "http://localhost:11434/v1/",
    //     },
    // });
    
    const llmWithCustomURL = new ChatOpenAI({
        model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
        temperature: 1,
        topP: 0.95,
        maxCompletionTokens: 16384,
        configuration: {
            apiKey: process.env["NVIDIA_API_KEY"] || (() => { throw new Error("NVIDIA_API_KEY environment variable is not set"); })(),
            baseURL: "https://integrate.api.nvidia.com/v1",
        }
    });

    const agent = createDeepAgent({
        model: llmWithCustomURL,
        backend: sandbox,
        systemPrompt: researchInstructions
    });

    const targetDir = "/home/agent/workspace/code";
    
    console.log(`Cloning repository into ${targetDir}...`);
    
    await cloneRepository(sandbox, "https://github.com/andrzejressel/ai-factory-ts.git", targetDir);

    console.log(`Cloning repository into ${targetDir}...`);
    
    
    
    // const result = await agent.invoke({
    //     messages: [{
    //         role: "user",
    //         content: "Modify the vitest.config.ts and packages.json, so the '*.int.test.ts' are run as integration tests, and the rest are run as unit tests. Default npm test command should run unit tests, and npm run test:integration should run integration tests."
    //     }],
    // });

    console.log("Invoking agent with user-provided message...");
    
    for await (const chunk of await agent.stream({
        messages: [{
            role: "user",
            content: userMessage,
        }],
    }, {
        streamMode: "updates"
    })) {
        console.log("Received chunk:", chunk);
    }
    
    // console.log(result)

    const gitDiff = await getGitDiff(sandbox);
    console.log("Git diff after agent modifications:\n", gitDiff);
    
    const { commitTitle, commitMessage, branchName } = await generateCommitInformation(llmWithCustomURL, gitDiff);
    console.log("Generated commit title:", commitTitle);
    console.log("Generated commit message:", commitMessage);
    console.log("Generated branch name:", branchName);

    const commandResponse1 = await sandbox.execute(`cd /home/agent/workspace/code && git checkout -b '${branchName}' && git add . && git commit -m '${commitTitle}\n\n${commitMessage}' && git push origin '${branchName}'`);
    if (commandResponse1.exitCode !== 0) {
        console.error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
        console.error(`Output: ${commandResponse1.output}`);
        throw new Error(`Failed to commit changes. Exit code: ${commandResponse1.exitCode}`);
    }

} finally {
    await sandbox.close();
}

//
// const agent2 = createAgent({
//     model: "ollama:gpt-oss:20b",
//     responseFormat: toolStrategy(DirectoriesInfo)
// })
//
// const result2 = await agent2.invoke({
//     messages: [
//         {role: "system", content: "Extract files and directories from following user message"},
//         {role: "user", content: result.messages[result.messages.length - 1].content}
//     ]
// })
//

// console.log(result2.structuredResponse);