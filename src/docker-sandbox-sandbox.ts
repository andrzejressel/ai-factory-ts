import {BaseSandbox, type ExecuteResponse, type FileDownloadResponse, type FileUploadResponse, type MaybePromise} from "deepagents";

import { spawn } from "node:child_process";
import { once } from 'node:events';

import { uuidv7 } from "uuidv7";
import {DOWNLOAD_CHUNK_BYTES, shQuote, UPLOAD_CHUNK_CHARS} from "./utils.ts";

export class DockerSandboxSandbox extends BaseSandbox {
    readonly id: string
    #isRunning: boolean
    
    constructor(options: {id: string}) {
        super();
        this.id = options.id;
        this.#isRunning = true;
    }
    
    static async create(options?: {kit?: string}): Promise<DockerSandboxSandbox> {
        const id = uuidv7();
        const args = ['create', 'sbx/shell', '--no-input', '--debug', '--name', id];
        if (options?.kit) {
            args.push('--kit', options.kit);
        }
        const process = spawn("sbx", args);
        const [code] = await once(process, 'exit');
        if (code !== 0) {
            throw new Error(`Failed to create sandbox with id ${id}. Exit code: ${code}`);
        }
        return new DockerSandboxSandbox({id});
    }
    
    async close(): Promise<void> {
        if (!this.#isRunning) {
            throw new Error(`Sandbox with id ${this.id} is already closed.`);
        }
        const process = spawn("sbx", ['delete', this.id, '--no-input', '--debug', "--force"]);
        const [code] = await once(process, 'exit');
        if (code !== 0) {
            throw new Error(`Failed to delete sandbox with id ${this.id}. Exit code: ${code}`);
        }
        this.#isRunning = false;
    }
    
    get isRunning(): boolean {
        return this.#isRunning;
    }
    
    execute(command: string): MaybePromise<ExecuteResponse> {
        const process = spawn("sbx", ['exec', '--no-input', this.id, 'sh', '-c', command]);
        const chunks: Buffer[] = [];

        process.stdout.on('data', (chunk) => {
            chunks.push(chunk);
        });

        process.stderr.on('data', (chunk) => {
            chunks.push(chunk);
        });

        return new Promise<ExecuteResponse>((resolve, reject) => {
            process.on('close', (code) => {
                const output = Buffer.concat(chunks).toString();
                resolve({
                    exitCode: code ?? 0,
                    output,
                    truncated: false,
                });
            });

            process.on('error', (err) => {
                console.error(`Failed to execute command [${command}] in sandbox [${this.id}]:`, err);
                reject(err);
            });
        });
        
        // throw new Error("Method not implemented.");
        // return undefined;
    }

    async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
        try {
            const results: FileDownloadResponse[] = [];

            for (const path of paths) {
                if (!path || path.includes('\0')) {
                    results.push({path, content: null, error: "invalid_path"});
                    continue;
                }
                const p = shQuote(path);

                // Check existence/type and get size in one call.
                const stat = await this.execute(
                    `if [ ! -e ${p} ]; then exit 44; ` +
                    `elif [ -d ${p} ]; then exit 45; ` +
                    `elif [ ! -r ${p} ]; then exit 46; ` +
                    `else wc -c < ${p}; fi`
                );
                if (stat.exitCode !== 0) {
                    results.push({
                        path,
                        content: null,
                        error:
                            stat.exitCode === 44 ? "file_not_found" :
                                stat.exitCode === 45 ? "is_directory" : "permission_denied",
                    });
                    continue;
                }

                const size = parseInt(stat.output.trim(), 10);
                const parts: Buffer[] = [];
                let failed = false;

                for (let offset = 0; offset < size; offset += DOWNLOAD_CHUNK_BYTES) {
                    const res = await this.execute(
                        `tail -c +${offset + 1} ${p} | head -c ${DOWNLOAD_CHUNK_BYTES} | base64 | tr -d '\\n'`
                    );
                    if (res.exitCode !== 0) {
                        failed = true;
                        break;
                    }
                    parts.push(Buffer.from(res.output.trim(), 'base64'));
                }

                const content = Buffer.concat(parts);
                if (failed || content.length !== size) {
                    console.error(`download of ${path} failed: expected ${size} bytes, got ${content.length}`);
                    results.push({path, content: null, error: "permission_denied"});
                } else {
                    results.push({path, content: new Uint8Array(content), error: null});
                }
            }
            return results;
        } catch (e) {
            console.error(`downloadFiles failed: ${e}`);
            throw e;
        }
    }

    async uploadFiles(files: Array<[string, Uint8Array]>): Promise<FileUploadResponse[]> {
        try {
            const results: FileUploadResponse[] = [];

            for (const [path, content] of files) {
                if (!path || path.includes('\0')) {
                    results.push({path, error: "invalid_path"});
                    continue;
                }
                const p = shQuote(path);

                const init = await this.execute(
                    `if [ -d ${p} ]; then exit 45; fi; mkdir -p "$(dirname ${p})" && : > ${p}`
                );
                if (init.exitCode !== 0) {
                    results.push({path, error: init.exitCode === 45 ? "is_directory" : "permission_denied"});
                    continue;
                }

                const b64 = Buffer.from(content).toString('base64');
                let ok = true;

                for (let i = 0; i < b64.length; i += UPLOAD_CHUNK_CHARS) {
                    const chunk = b64.slice(i, i + UPLOAD_CHUNK_CHARS);
                    const res = await this.execute(`printf '%s' '${chunk}' | base64 -d >> ${p}`);
                    if (res.exitCode !== 0) {
                        console.error(`upload chunk failed for ${path}: ${res.output}`);
                        ok = false;
                        break;
                    }
                }

                // Verify the size on disk matches what we sent.
                if (ok) {
                    const check = await this.execute(`wc -c < ${p}`);
                    if (parseInt(check.output.trim(), 10) !== content.length) {
                        console.error(`size mismatch for ${path}: sent ${content.length}, got ${check.output.trim()}`);
                        ok = false;
                    }
                }

                results.push({path, error: ok ? null : "permission_denied"});
            }
            return results;
        } catch (e) {
            console.error(`uploadFiles failed: ${e}`);
            throw e;
        }
    }
    
}