export declare function listOllamaModels(baseUrl: string, timeoutMs?: number): Promise<string[]>;
/** Streams tokens from Ollama's /api/generate. Calls onToken for each piece of text. */
export declare function streamOllama(baseUrl: string, model: string, prompt: string, onToken: (token: string) => void, 
/** Abort to stop Ollama generating, e.g. when the browser tab closes. */
signal?: AbortSignal): Promise<void>;
