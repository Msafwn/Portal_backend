import ChatSession from '../models/ChatSession.js';
import Job from '../models/Job.js';
import User from '../models/User.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const getChatSessions = asyncHandler(async (req, res) => {
  const sessions = await ChatSession.find({ user: req.user._id })
    .sort({ updatedAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, sessions, 'Chat sessions retrieved successfully'));
});

export const sendChatMessage = asyncHandler(async (req, res) => {
  const { sessionId: rawSessionId, message } = req.body;
  if (typeof message !== 'string' || !message.trim()) {
    throw new ApiError(400, 'Message text is required');
  }
  if (rawSessionId !== undefined && typeof rawSessionId !== 'string') {
    throw new ApiError(400, 'Session ID must be a string');
  }

  const sessionId = rawSessionId?.trim() || `session-${Date.now()}`;
  const trimmedMessage = message.trim();
  const [candidate, jobs, session] = await Promise.all([
    User.findById(req.user._id).select('name role department skills'),
    Job.find({ status: 'Open' })
      .select('title company department location workMode jobType')
      .limit(50)
      .lean(),
    ChatSession.findOne({ user: req.user._id, sessionId }),
  ]);
  if (!candidate) throw new ApiError(404, 'Candidate not found');

  const candidateRole = String(candidate.role || '').toLowerCase();
  const roleFilteredJobs = jobs.filter((job) => {
    const jobType = String(job.jobType || '').toLowerCase();
    if (candidateRole === 'student') {
      return jobType.includes('intern') || jobType.includes('part') || jobType.includes('scholar');
    }
    if (candidateRole === 'fresh_graduate') {
      return jobType.includes('entry') || jobType.includes('train') || jobType.includes('full');
    }
    if (candidateRole === 'experienced' || candidateRole === 'professional') {
      return jobType.includes('mid') || jobType.includes('senior') || jobType.includes('exp') || jobType.includes('contract');
    }
    return false;
  }).slice(0, 6);

  const previousMessages = session?.messages || [];
  let pythonResponse;
  try {
    const pythonAiUrl = process.env.PYTHON_AI_URL || 'http://127.0.0.1:8000';
    const response = await fetch(`${pythonAiUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        message: trimmedMessage,
        role: candidate.role,
        profile: {
          name: candidate.name || '',
          role: candidate.role || '',
          department: candidate.department || '',
          skills: (candidate.skills || []).map((skill) =>
            typeof skill === 'string' ? skill : skill?.name || ''
          ),
        },
        history: previousMessages.slice(-8).map(({ sender, text }) => ({ sender, text })),
        jobs: roleFilteredJobs,
      }),
    });

    let responseData;
    try {
      responseData = await response.json();
    } catch {
      throw new ApiError(502, 'Career AI returned an invalid response.');
    }
    if (!response.ok) {
      throw new ApiError(
        response.status === 429 ? 503 : 502,
        responseData?.detail || 'Career AI is currently unavailable.'
      );
    }
    if (
      typeof responseData?.text !== 'string' ||
      !responseData.text.trim() ||
      typeof responseData?.source !== 'string' ||
      !responseData.source.startsWith('groq_')
    ) {
      throw new ApiError(503, 'Live Groq AI is unavailable. Please try again later.');
    }
    pythonResponse = responseData;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('Career AI request failed:', error);
    throw new ApiError(503, 'Career AI is unreachable. Please try again later.');
  }

  const userMessage = {
    id: `msg-user-${Date.now()}`,
    sender: 'user',
    text: trimmedMessage,
    timestamp: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    attachments: null,
    source: 'user',
  };
  const aiMessage = {
    id: `msg-ai-${Date.now()}`,
    sender: 'ai',
    text: pythonResponse.text.trim(),
    timestamp: new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    attachments: null,
    source: pythonResponse.source,
  };

  const chatSession = session || new ChatSession({
    user: req.user._id,
    sessionId,
    title: trimmedMessage.slice(0, 30) + (trimmedMessage.length > 30 ? '...' : ''),
    messages: [],
  });
  if (chatSession.messages.filter((item) => item.sender === 'user').length === 0) {
    chatSession.title = trimmedMessage.slice(0, 30) + (trimmedMessage.length > 30 ? '...' : '');
  }
  chatSession.messages.push(userMessage, aiMessage);
  await chatSession.save();

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        sessionId: chatSession.sessionId,
        title: chatSession.title,
        message: aiMessage,
        userMessage,
        messagesCount: chatSession.messages.length,
      },
      'AI response generated successfully'
    )
  );
});

export const saveChatSession = asyncHandler(async (req, res) => {
  const { sessionId, title, messages } = req.body;
  if (!sessionId || typeof sessionId !== 'string') {
    throw new ApiError(400, 'Session ID is required');
  }
  if (!Array.isArray(messages)) {
    throw new ApiError(400, 'Chat messages must be an array');
  }

  const updatedSession = await ChatSession.findOneAndUpdate(
    { user: req.user._id, sessionId },
    {
      $set: {
        title: typeof title === 'string' && title.trim() ? title.trim() : 'Career Advisory Session',
        messages,
      },
    },
    { new: true, upsert: true }
  );

  return res
    .status(200)
    .json(new ApiResponse(200, updatedSession, 'Chat session saved successfully'));
});

export const getChatSessionById = asyncHandler(async (req, res) => {
  const session = await ChatSession.findOne({
    user: req.user._id,
    sessionId: req.params.sessionId,
  });
  if (!session) throw new ApiError(404, 'Chat session not found');

  return res
    .status(200)
    .json(new ApiResponse(200, session, 'Chat session retrieved successfully'));
});

export const deleteChatSession = asyncHandler(async (req, res) => {
  const deleted = await ChatSession.findOneAndDelete({
    user: req.user._id,
    sessionId: req.params.sessionId,
  });
  if (!deleted) throw new ApiError(404, 'Chat session not found');

  return res
    .status(200)
    .json(new ApiResponse(200, null, 'Chat session deleted successfully'));
});

export const clearAllChatSessions = asyncHandler(async (req, res) => {
  await ChatSession.deleteMany({ user: req.user._id });

  return res
    .status(200)
    .json(new ApiResponse(200, null, 'All chat sessions cleared successfully'));
});
