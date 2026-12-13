// src/types/generator.d.ts
declare module "@/lib/generateStack" {
  export type GenerateMode = "free" | "premium";
  export interface GenerateOptions {
    requiredOwnerId?: string;
    mode?: GenerateMode;
    maxItems?: number;
    forceRegenerate?: boolean;
    inputSnapshotHash?: string;
    generationReason?: string;
    supersedesStackId?: string | null;
  }
  // Ambient declaration so TS accepts the second argument for now.
  // We'll implement this signature in A2 inside generateStack.ts.
  export function generateStackForSubmission(
    submissionId: string,
    options?: GenerateOptions
  ): Promise<any>;
}
