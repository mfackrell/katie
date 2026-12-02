// These model families do not produce conversational text through the chat adapters.
// A registry text modality does not guarantee compatibility with these adapters.
// Realtime text output requires /v1/realtime, which these adapters do not implement.
// https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini
export function isNonConversationalModel(modelId: string): boolean {
  return /(?:^|[-_.])(lyria|veo|sora|music|tts|transcribe|transcription|whisper|embedding|embeddings|moderation|audio-gen|speech-gen|voice-gen|lip-sync|realtime)(?:$|[-_.])/i.test(modelId);
}
