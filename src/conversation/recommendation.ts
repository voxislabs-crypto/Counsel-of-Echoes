import {
  conversationRecommendationSchema,
  type ConversationRecommendation
} from "./schemas.js";

const fence = /```recommendation\s*([\s\S]*?)```/i;

export function extractRecommendation(text: string): {
  prose: string;
  recommendation?: ConversationRecommendation;
  malformed: boolean;
} {
  const match = fence.exec(text);
  if (!match) {
    return { prose: text.trim(), malformed: false };
  }

  try {
    const recommendation = conversationRecommendationSchema.parse(JSON.parse(match[1]));
    const prose = `${text.slice(0, match.index)}${text.slice(match.index + match[0].length)}`.replace(/\n{3,}/g, "\n\n").trim();
    return {
      prose: prose || "Recommendation recorded.",
      recommendation,
      malformed: false
    };
  } catch {
    return { prose: text.trim(), malformed: true };
  }
}
