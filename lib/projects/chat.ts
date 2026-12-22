/**
 * Compatibility exports. Project command execution lives in Developer service,
 * not in ordinary standalone Katie's conversation-state implementation.
 */
export { startProjectIntent, selfCodeChangeIntent, gameProjectIntent, followupProjectIntent,
  isProjectStopIntent, isProjectResumeIntent, referencedProjectBrief, handleProjectChat, isDeveloperConversation
} from '@/lib/developer/project-conversation';
