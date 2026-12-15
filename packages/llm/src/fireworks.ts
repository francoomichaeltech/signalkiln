/**
 * Model settings for a single Fireworks request.
 */
export interface FireworksModelSettings {
  readonly model: string;
  readonly maxTokens?: number | undefined;
  readonly temperature?: number | undefined;
}

/**
 * A prompt to send to the model. Contributor text must be embedded inside the
 * delimited user message, never as instructions.
 */
export interface FireworksPrompt {
  readonly system: string;
  readonly user: string;
}

/**
 * A completion returned by Fireworks.
 */
export interface FireworksCompletion {
  readonly text: string;
  readonly finishReason: "stop" | "length";
}

/**
 * Placeholder interface for the Fireworks client. The real client will make
 * network calls to the Fireworks API; this scaffold only fixes the contract.
 */
export interface FireworksClient {
  generate(prompt: FireworksPrompt, settings: FireworksModelSettings): Promise<FireworksCompletion>;
}

export interface FireworksClientOptions {
  readonly apiKey: string;
  readonly baseUrl?: string | undefined;
}

/**
 * Creates a Fireworks client. Not implemented yet: this scaffold makes no
 * network calls. Network support will arrive in a later change.
 */
export function createFireworksClient(_options: FireworksClientOptions): FireworksClient {
  throw new Error(
    "The Fireworks client is not implemented yet. Network support will arrive in a later change.",
  );
}
