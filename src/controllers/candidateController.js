import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import User from '../models/User.js';
import Job from '../models/Job.js';
import Application from '../models/Application.js';
import InterviewSession from '../models/InterviewSession.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getCandidateRoleMatchJobs } from '../utils/candidateJobMatching.js';
import { calculate503020Match } from './jobController.js';
import {
  getAuthenticatedResumeDeliveryUrl,
  uploadAvatarToCloudinary,
  uploadResumeToCloudinary,
} from '../config/cloudinary.js';

/**
 * Calculate profile completion metrics from saved candidate data.
 */
export const computeCandidateStats = (user) => {
  let completion = 0;

  // Basic Info (35%)
  if (user.name) completion += 5;
  if (user.avatar) completion += 10;
  if (user.headline) completion += 10;
  if (user.bio) completion += 10;
  if (user.phone) completion += 5;
  if (user.location) completion += 5;

  // Social Links (10%)
  if (user.links?.github || user.links?.linkedin || user.links?.portfolio) {
    completion += 10;
  }

  // Skills (20%)
  const skillsCount = user.skills?.length || 0;
  if (skillsCount >= 5) completion += 20;
  else if (skillsCount >= 1) completion += skillsCount * 4;

  // Education (15%)
  const eduCount = user.education?.length || 0;
  if (eduCount >= 1) completion += 15;

  // Experience / Projects (10%)
  const expCount = user.experience?.length || 0;
  if (expCount >= 1) completion += 10;

  // Resume Upload (10%)
  if (user.resumeFileName || user.resumeUrl) {
    completion += 10;
  }

  completion = Math.min(100, completion);

  const checklist = {
    personalInfoVerified: Boolean(user.name && user.headline && user.bio),
    technicalSkillsAdded: skillsCount >= 3,
    academicCredentialsRecorded: eduCount >= 1,
    workExperienceRecorded: expCount >= 1,
    resumeUploaded: Boolean(user.resumeFileName || user.resumeUrl),
    connectedProfilesLinked: Boolean(
      user.links?.github || user.links?.linkedin || user.links?.portfolio
    ),
  };

  return {
    profileCompletion: completion,
    skillsCount,
    educationCount: eduCount,
    experienceCount: expCount,
    certificationsCount: user.certifications?.length || 0,
    checklist,
  };
};

const PYTHON_AI_URL = process.env.PYTHON_AI_URL || 'http://127.0.0.1:8000';

/**
 * Scan an actual uploaded PDF/DOCX resume file via Python NLP (/api/evaluate-resume-file)
 */
export const callPythonAiResumeFileScan = async (user, fileSource, originalFilename = 'resume.pdf') => {
  try {
    const hasBuffer = Buffer.isBuffer(fileSource);
    if (!hasBuffer && (!fileSource || !fs.existsSync(fileSource))) {
      return null;
    }

    // Compare the resume with an open job from the candidate's saved department when available.
    let targetJobDescription = '';
    try {
      const dept = (user.department || '').trim();
      const matchingJob = dept
        ? await Job.findOne({
            status: 'Open',
            department: new RegExp(dept.split('&')[0].trim(), 'i'),
          }).lean()
        : null;
      if (matchingJob) {
        const reqSkills = (matchingJob.requiredSkills || []).join(', ');
        targetJobDescription = `${matchingJob.title} in ${matchingJob.department}. Required skills: ${reqSkills}. ${matchingJob.description || ''}`.trim();
      }
    } catch (error) {
      console.warn('Could not load a department-matched job for resume analysis:', error);
    }
    if (!targetJobDescription) {
      targetJobDescription =
        'Software and professional role. Assess the resume for relevant skills, education, work experience, projects, and certifications.';
    }

    const fileBuffer = hasBuffer ? fileSource : fs.readFileSync(fileSource);
    const form = new FormData();
    form.append(
      'file',
      new Blob([fileBuffer]),
      originalFilename || (hasBuffer ? 'resume.pdf' : path.basename(fileSource))
    );
    form.append('candidate_name', user.name);
    form.append('job_description', targetJobDescription);

    const pyRes = await fetch(`${PYTHON_AI_URL}/api/evaluate-resume-file`, {
      method: 'POST',
      body: form,
    });

    if (!pyRes.ok) {
      return null;
    }

    const pyJson = await pyRes.json();
    const ev = pyJson?.data;
    if (!ev || typeof ev.overall_ats_score !== 'number') {
      return null;
    }

    const overallScore = Math.round(ev.overall_ats_score);
    const readinessBadge =
      overallScore >= 85
        ? 'High ATS Readiness'
        : overallScore >= 70
        ? 'Moderate ATS Readiness'
        : 'Needs Optimization';

    const recommendation =
      ev.ai_feedback?.actionable_tips?.[0] ||
      ev.ai_feedback?.summary ||
      null;

    const atsAnalysis = {
      overallScore,
      readinessBadge,
      sections: Array.isArray(ev.sections_analysis) ? ev.sections_analysis : [],
      recommendation,
      extractedSkills: Array.isArray(ev.extracted_skills) ? ev.extracted_skills : [],
      quickMetrics: {
        skillsCount:
          typeof ev.skills_count === 'number'
            ? ev.skills_count
            : Array.isArray(ev.extracted_skills)
            ? ev.extracted_skills.length
            : null,
        matchPercentage: ev.mathematical_match?.match_percentage ?? null,
        sourceType: ev.source_type ?? null,
        nerEngine: ev.custom_nlp?.engine ?? null,
      },
    };

    const draft = ev.profile_draft && typeof ev.profile_draft === 'object'
      ? ev.profile_draft
      : {};
    const profileDraft = {
      skills: Array.isArray(draft.skills)
        ? draft.skills
        : atsAnalysis.extractedSkills,
      education: Array.isArray(draft.education) ? draft.education : [],
      experience: Array.isArray(draft.experience) ? draft.experience : [],
      certifications: Array.isArray(draft.certifications) ? draft.certifications : [],
    };

    return {
      atsAnalysis,
      extractedSkills: atsAnalysis.extractedSkills,
      profileDraft,
      raw: ev,
    };
  } catch (err) {
    console.warn('Python resume file scan failed:', err.message);
    return null;
  }
};

/**
 * Call Python AI FastAPI Microservice for NLP, TF-IDF vectorization, and ATS scoring
 */
export const callPythonAiCandidateEvaluation = async (user) => {
  try {
    const payload = {
      name: user.name || 'Candidate',
      headline: user.headline || '',
      bio: user.bio || '',
      department: user.department || '',
      role: user.role || '',
      phone: user.phone || '',
      location: user.location || '',
      skills: (user.skills || []).map((s) =>
        typeof s === 'string' ? s : s.name
      ),
      education: (user.education || []).map((e) => ({
        degree: e.degree || '',
        institute: e.institute || '',
        field: e.field || '',
        cgpa: e.cgpa || e.gradeOrCgpa || '',
        graduationYear: e.graduationYear || '',
        status: e.status || '',
      })),
      experience: (user.experience || []).map((x) => ({
        type: x.type || 'experience',
        title: x.title || '',
        company: x.company || '',
        duration: x.duration || '',
        link: x.link || '',
        description: x.description || '',
      })),
      links: user.links || {},
      resumeFileName: user.resumeFileName || '',
      resumeUrl: user.resumeUrl || '',
    };

    const response = await fetch(
      `${PYTHON_AI_URL}/api/evaluate-candidate-profile`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );

    if (!response.ok) {
      throw new Error(`Python AI service returned HTTP ${response.status}`);
    }
    const result = await response.json();
    const data = result?.data;
    if (
      typeof data?.profileCompletion !== 'number' ||
      typeof data?.matchIndex !== 'number' ||
      !data.atsAnalysis
    ) {
      throw new Error('Python AI service returned an invalid candidate analysis.');
    }

    const checklist = data.checklist || {};
    return {
      stats: {
        profileCompletion: data.profileCompletion,
        matchIndex: data.matchIndex,
        skillsCount: data.skillsCount,
        educationCount: data.educationCount,
        experienceCount: data.experienceCount,
        checklist: {
          ...checklist,
          academicCredentialsRecorded:
            checklist.academicCredentialsRecorded ??
            checklist.academicQualificationsRecorded,
        },
        nlpDetails: data.nlpDetails,
        engine: 'Python Hybrid NLP Microservice (spaCy + TF-IDF)',
        aiAvailable: true,
      },
      atsAnalysis: data.atsAnalysis,
    };
  } catch (err) {
    console.warn('Python AI candidate analysis unavailable:', err.message);
    return {
      stats: {
        ...computeCandidateStats(user),
        aiAvailable: false,
      },
      atsAnalysis: null,
    };
  }
};

// ==========================================
// 1. Candidate Profile Overview (GET & PUT)
// ==========================================


// GET /api/candidate/dashboard
export const getCandidateDashboard = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select(
    '-password -refreshToken'
  );

  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  // 1. Fetch user applications
  const myApplications = await Application.find({ candidate: req.user.id })
    .populate('job', 'title company location department matchScore')
    .sort({ createdAt: -1 })
    .lean();

  const appliedJobIds = myApplications.map((app) =>
    app.job?._id ? String(app.job._id) : String(app.job)
  );

  // 2. Fetch latest interview session
  const nextInterview = await InterviewSession.findOne({ candidate: req.user.id })
    .sort({ createdAt: -1 })
    .lean();

  // AI analysis can be unavailable; profile and application data remain usable.
  const { stats, atsAnalysis } = await callPythonAiCandidateEvaluation(user);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profile: user,
        stats,
        atsAnalysis,
        appliedJobIds,
        applicationsCount: myApplications.length,
        myApplications,
        nextInterview: nextInterview
          ? {
              id: nextInterview._id,
              roleTitle: nextInterview.roleTitle,
              department: nextInterview.department,
              overallScore: nextInterview.overallScore,
              date: nextInterview.createdAt,
            }
          : null,
      },
      'Candidate dashboard statistics retrieved successfully'
    )
  );
});

// GET /api/candidate/profile
export const getCandidateProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select(
    '-password -refreshToken'
  );

  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  const { stats, atsAnalysis } = await callPythonAiCandidateEvaluation(user);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profile: user,
        stats,
        atsAnalysis,
      },
      'Candidate profile and statistics retrieved successfully'
    )
  );
});

// PUT /api/candidate/profile
export const updateCandidateProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  const allowedSimpleFields = [
    'name',
    'department',
    'phone',
    'location',
    'headline',
    'bio',
    'avatar',
    'links',
    'resumeUrl',
    'resumeFileName',
    'resumeFileSize',
  ];

  allowedSimpleFields.forEach((field) => {
    if (req.body[field] !== undefined) {
      user[field] = req.body[field];
    }
  });

  // Skills sync
  if (req.body.skills !== undefined && Array.isArray(req.body.skills)) {
    user.skills = req.body.skills.map((s) =>
      typeof s === 'string'
        ? { name: s.trim().toLowerCase() }
        : {
            name: (s.name || '').trim().toLowerCase(),
            ...(s.proficiency && { proficiency: s.proficiency }),
            ...(s.skill && { skill: s.skill }),
          }
    );
  }

  // Education sync
  if (req.body.education !== undefined && Array.isArray(req.body.education)) {
    user.education = req.body.education.map((edu) => ({
      ...(edu._id && { _id: edu._id }),
      degree: edu.degree || '',
      institute: edu.institute || '',
      field: edu.field || '',
      startYear:
        edu.startYear ||
        (edu.graduationYear ? Number(edu.graduationYear) - 4 : undefined),
      endYear:
        edu.endYear ||
        (edu.graduationYear ? Number(edu.graduationYear) : undefined),
      graduationYear: edu.graduationYear
        ? String(edu.graduationYear)
        : edu.endYear
          ? String(edu.endYear)
          : '',
      gradeOrCgpa: edu.gradeOrCgpa || edu.cgpa || '',
      cgpa: edu.cgpa || edu.gradeOrCgpa || '',
      status: edu.status || undefined,
    }));
  }

  // Experience sync
  if (req.body.experience !== undefined && Array.isArray(req.body.experience)) {
    user.experience = req.body.experience.map((exp) => ({
      ...(exp._id && { _id: exp._id }),
      type: exp.type || 'experience',
      title: exp.title || '',
      company: exp.company || '',
      duration: exp.duration || '',
      location: exp.location || '',
      startDate: exp.startDate || undefined,
      endDate: exp.endDate || undefined,
      current: exp.current || false,
      description: exp.description || '',
      link: exp.link || '',
    }));
  }

  // Certifications sync
  if (
    req.body.certifications !== undefined &&
    Array.isArray(req.body.certifications)
  ) {
    user.certifications = req.body.certifications.map((cert) => ({
      ...(cert._id && { _id: cert._id }),
      name: cert.name || '',
      issuingOrganization: cert.issuingOrganization || '',
      issueDate: cert.issueDate || undefined,
      credentialUrl: cert.credentialUrl || '',
    }));
  }

  if (req.body.resumeFileName || req.body.resumeUrl) {
    user.resumeUploadedAt = new Date();
  }

  user.profileCompleted = true;
  await user.save();

  const updatedUser = await User.findById(user._id).select(
    '-password -refreshToken'
  );
  const { stats, atsAnalysis } =
    await callPythonAiCandidateEvaluation(updatedUser);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profile: updatedUser,
        stats,
        atsAnalysis,
      },
      'Candidate profile successfully synchronized'
    )
  );
});

// ==========================================
// 2. Avatar Photo Upload (File or Base64)
// ==========================================

export const uploadAvatarFile = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, 'Please upload an image file');
  }

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  const publicId = `candidate-avatars/${user._id}`;
  const cloudinaryAsset = await uploadAvatarToCloudinary(
    req.file.buffer,
    publicId
  );
  if (!cloudinaryAsset.secure_url) {
    throw new ApiError(502, 'Cloudinary did not return the avatar URL.');
  }

  const avatarUrl = cloudinaryAsset.secure_url;
  user.avatar = avatarUrl;
  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { avatar: avatarUrl },
        'Avatar image uploaded and synchronized with candidate profile'
      )
    );
});

// ==========================================
// 3. Technical Skills (CRUD)
// ==========================================

export const getSkills = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select('skills');
  if (!user) throw new ApiError(404, 'Candidate not found');

  return res
    .status(200)
    .json(
      new ApiResponse(200, user.skills, 'Candidate technical skills retrieved')
    );
});

export const addSkill = asyncHandler(async (req, res) => {
  const { name, proficiency } = req.body;
  if (!name || !name.trim()) {
    throw new ApiError(400, 'Skill name is required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  const cleanName = name.trim().toLowerCase();
  const exists = user.skills.some((s) => s.name.toLowerCase() === cleanName);
  if (exists) {
    throw new ApiError(400, `Skill "${name}" is already in your profile`);
  }

  if (user.skills.length >= 15) {
    throw new ApiError(400, 'Maximum limit of 15 technical skills reached');
  }

  user.skills.push({
    name: cleanName,
    ...(proficiency && { proficiency }),
  });

  await user.save();

  return res
    .status(201)
    .json(
      new ApiResponse(201, user.skills, `Skill "${name}" added successfully`)
    );
});

export const updateSkills = asyncHandler(async (req, res) => {
  const { skills } = req.body;
  if (!Array.isArray(skills)) {
    throw new ApiError(400, 'Skills must be an array');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.skills = skills.slice(0, 15).map((s) =>
    typeof s === 'string'
      ? { name: s.trim().toLowerCase() }
      : {
          name: (s.name || '').trim().toLowerCase(),
          ...(s.proficiency && { proficiency: s.proficiency }),
        }
  );

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.skills,
        'Candidate technical skills updated successfully'
      )
    );
});

export const deleteSkill = asyncHandler(async (req, res) => {
  const { skillName } = req.params;
  const target = decodeURIComponent(skillName).trim().toLowerCase();

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.skills = user.skills.filter((s) => s.name.toLowerCase() !== target);
  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.skills,
        `Skill "${target}" removed successfully`
      )
    );
});

// ==========================================
// 4. Academic Education & Degrees (CRUD)
// ==========================================

export const getEducation = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select('education');
  if (!user) throw new ApiError(404, 'Candidate not found');

  return res
    .status(200)
    .json(
      new ApiResponse(200, user.education, 'Education credentials retrieved')
    );
});

export const addEducation = asyncHandler(async (req, res) => {
  const { degree, institute, field, cgpa, graduationYear, status } = req.body;

  if (!degree || !institute || !status?.trim()) {
    throw new ApiError(400, 'Degree, institute, and enrollment status are required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.education.unshift({
    degree: degree.trim(),
    institute: institute.trim(),
    field: field?.trim() || '',
    cgpa: cgpa?.trim() || '',
    gradeOrCgpa: cgpa?.trim() || '',
    graduationYear: graduationYear ? String(graduationYear).trim() : '',
    endYear: graduationYear ? Number(graduationYear) : undefined,
    status: status?.trim() || '',
  });

  await user.save();

  return res
    .status(201)
    .json(
      new ApiResponse(
        201,
        user.education,
        'Education credential added successfully'
      )
    );
});

export const updateEducation = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { degree, institute, field, cgpa, graduationYear, status } = req.body;

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  const item =
    user.education.id(id) ||
    user.education.find((e) => e._id?.toString() === id || e.degree === id);
  if (!item) {
    throw new ApiError(404, 'Education credential not found');
  }

  if (degree) item.degree = degree.trim();
  if (institute) item.institute = institute.trim();
  if (field !== undefined) item.field = field.trim();
  if (cgpa !== undefined) {
    item.cgpa = cgpa.trim();
    item.gradeOrCgpa = cgpa.trim();
  }
  if (graduationYear !== undefined) {
    item.graduationYear = String(graduationYear).trim();
    item.endYear = Number(graduationYear);
  }
  if (status !== undefined) item.status = status;

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.education,
        'Education credential updated successfully'
      )
    );
});

export const deleteEducation = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) throw new ApiError(404, 'Candidate not found');

  user.education = user.education.filter(
    (item) => item._id?.toString() !== id && item.degree !== id
  );

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.education,
        'Education credential removed successfully'
      )
    );
});

// ==========================================
// 5. Work Experience & Projects (CRUD)
// ==========================================

export const getExperience = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select('experience');
  if (!user) throw new ApiError(404, 'Candidate not found');

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.experience,
        'Work experience and projects retrieved'
      )
    );
});

export const addExperience = asyncHandler(async (req, res) => {
  const { type, title, company, duration, description, link, location } =
    req.body;

  if (!title?.trim() || !company?.trim()) {
    throw new ApiError(400, 'Title and company or project organization are required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.experience.unshift({
    type: type || 'experience',
    title: title.trim(),
    company: company.trim(),
    duration: duration?.trim() || '',
    description: description?.trim() || '',
    link: link?.trim() || '',
    location: location?.trim() || '',
  });

  await user.save();

  return res
    .status(201)
    .json(
      new ApiResponse(
        201,
        user.experience,
        'Experience record added successfully'
      )
    );
});

export const updateExperience = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { type, title, company, duration, description, link, location } =
    req.body;

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  const item =
    user.experience.id(id) ||
    user.experience.find((e) => e._id?.toString() === id || e.title === id);
  if (!item) {
    throw new ApiError(404, 'Experience entry not found');
  }

  if (type) item.type = type;
  if (title) item.title = title.trim();
  if (company !== undefined) item.company = company.trim();
  if (duration !== undefined) item.duration = duration.trim();
  if (description !== undefined) item.description = description.trim();
  if (link !== undefined) item.link = link.trim();
  if (location !== undefined) item.location = location.trim();

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.experience,
        'Experience record updated successfully'
      )
    );
});

export const deleteExperience = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) throw new ApiError(404, 'Candidate not found');

  user.experience = user.experience.filter(
    (item) => item._id?.toString() !== id && item.title !== id
  );

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.experience,
        'Experience record removed successfully'
      )
    );
});

// ==========================================
// 6. Certifications & Accreditations (CRUD)
// ==========================================

export const getCertifications = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select('certifications');
  if (!user) throw new ApiError(404, 'Candidate not found');

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.certifications,
        'Candidate certifications retrieved'
      )
    );
});

export const addCertification = asyncHandler(async (req, res) => {
  const { name, issuingOrganization, issueDate, credentialUrl } = req.body;

  if (!name || !name.trim()) {
    throw new ApiError(400, 'Certification name is required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.certifications.unshift({
    name: name.trim(),
    issuingOrganization: issuingOrganization?.trim() || '',
    issueDate: issueDate || new Date(),
    credentialUrl: credentialUrl?.trim() || '',
  });

  await user.save();

  return res
    .status(201)
    .json(
      new ApiResponse(
        201,
        user.certifications,
        'Certification added successfully'
      )
    );
});

export const deleteCertification = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) throw new ApiError(404, 'Candidate not found');

  user.certifications = user.certifications.filter(
    (c) => c._id?.toString() !== id && c.name !== id
  );

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.certifications,
        'Certification removed successfully'
      )
    );
});

// ==========================================
// 7. Resume & ATS Diagnostics
// ==========================================

export const uploadResumeFile = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ApiError(400, 'Please upload a PDF or DOC/DOCX resume file');
  }

  const user = await User.findById(req.user.id).select(
    '+resumeCloudinaryPublicId'
  );
  if (!user) throw new ApiError(404, 'Candidate not found');

  const fileName = req.file.originalname;
  const fileSize = `${(req.file.size / (1024 * 1024)).toFixed(1)} MB`;
  const publicId = `candidate-resume-${randomUUID()}${path.extname(fileName).toLowerCase()}`;
  const cloudinaryAsset = await uploadResumeToCloudinary(
    req.file.buffer,
    publicId
  );
  const resumeUrl = `/uploads/resumes/${cloudinaryAsset.public_id}`;

  user.resumeUrl = resumeUrl;
  user.resumeCloudinaryPublicId = cloudinaryAsset.public_id;
  user.resumeFileName = fileName;
  user.resumeFileSize = fileSize;
  user.resumeUploadedAt = new Date();

  // Scan the uploaded PDF/DOCX file via Python NLP (PyMuPDF + spaCy NER + TF-IDF)
  const fileScanResult = await callPythonAiResumeFileScan(
    user,
    req.file.buffer,
    fileName
  );
  const extractedSkills = fileScanResult?.extractedSkills || [];
  const profileDraft = fileScanResult?.profileDraft || {
    skills: extractedSkills,
    education: [],
    experience: [],
    certifications: [],
  };

  await user.save();

  const { atsAnalysis } = fileScanResult || (await callPythonAiCandidateEvaluation(user));

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          resumeUrl,
          resumeFileName: fileName,
          resumeFileSize: fileSize,
          resumeUploadedAt: user.resumeUploadedAt,
          atsAnalysis,
          extractedSkills,
          profileDraft,
          requiresReview: true,
        },
        atsAnalysis
          ? 'Resume uploaded and analyzed by the Python NLP service'
          : 'Resume uploaded; AI analysis is currently unavailable'
      )
    );
  });

  export const confirmResumeProfileDraft = asyncHandler(async (req, res) => {
    const user = await User.findById(req.user.id);
    if (!user) throw new ApiError(404, 'Candidate not found');

    const { skills = [], education = [], experience = [], certifications = [] } = req.body;

    if (
      !Array.isArray(skills) ||
      !Array.isArray(education) ||
      !Array.isArray(experience) ||
      !Array.isArray(certifications)
    ) {
      throw new ApiError(400, 'Review payload must contain arrays for profile fields');
    }

    const existingSkillKeys = new Set(
      (user.skills || []).map((item) =>
        String(typeof item === 'string' ? item : item?.name || '')
          .trim()
          .toLowerCase()
      )
    );
    skills.forEach((skill) => {
      const name = typeof skill === 'string' ? skill : skill?.name;
      const cleanName = String(name || '').trim();
      if (cleanName && !existingSkillKeys.has(cleanName.toLowerCase())) {
        existingSkillKeys.add(cleanName.toLowerCase());
        user.skills.push({ name: cleanName.toLowerCase() });
      }
    });

    const educationKey = (item) =>
      `${String(item.degree || '').trim().toLowerCase()}|${String(item.institute || '').trim().toLowerCase()}|${String(item.graduationYear || item.endYear || '').trim()}`;
    const existingEducationKeys = new Set(
      (user.education || []).map(educationKey)
    );
    education.forEach((item) => {
      const degree = String(item.degree || '').trim();
      const institute = String(item.institute || '').trim();
      if (!degree || !institute) return;
      const key = educationKey(item);
      if (existingEducationKeys.has(key)) return;
      existingEducationKeys.add(key);
      user.education.push({
        degree,
        institute,
        field: String(item.field || '').trim(),
        startYear: item.startYear ? Number(item.startYear) : undefined,
        endYear: item.endYear ? Number(item.endYear) : undefined,
        graduationYear: String(item.graduationYear || item.endYear || '').trim(),
        gradeOrCgpa: String(item.gradeOrCgpa || item.cgpa || '').trim(),
        cgpa: String(item.cgpa || item.gradeOrCgpa || '').trim(),
        status: String(item.status || 'Completed').trim(),
      });
    });

    const experienceKey = (item) =>
      `${String(item.title || '').trim().toLowerCase()}|${String(item.company || '').trim().toLowerCase()}|${String(item.duration || '').trim().toLowerCase()}`;
    const existingExperienceKeys = new Set(
      (user.experience || []).map(experienceKey)
    );
    experience.forEach((item) => {
      const title = String(item.title || '').trim();
      const company = String(item.company || '').trim();
      if (!title || !company) return;
      const key = experienceKey(item);
      if (existingExperienceKeys.has(key)) return;
      existingExperienceKeys.add(key);
      user.experience.push({
        type: item.type === 'project' ? 'project' : 'experience',
        title,
        company,
        duration: String(item.duration || '').trim(),
        location: String(item.location || '').trim(),
        startDate: item.startDate || undefined,
        endDate: item.endDate || undefined,
        current: Boolean(item.current),
        description: String(item.description || '').trim(),
        link: String(item.link || '').trim(),
      });
    });

    const existingCertificationKeys = new Set(
      (user.certifications || []).map((item) =>
        String(item.name || '').trim().toLowerCase()
      )
    );
    certifications.forEach((item) => {
      const name = String(item.name || '').trim();
      if (!name || existingCertificationKeys.has(name.toLowerCase())) return;
      existingCertificationKeys.add(name.toLowerCase());
      user.certifications.push({
        name,
        issuingOrganization: String(item.issuingOrganization || '').trim(),
        issueDate: item.issueDate || undefined,
        credentialUrl: String(item.credentialUrl || '').trim(),
      });
    });

    await user.save();

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          profile: user,
          skills: user.skills,
          education: user.education,
          experience: user.experience,
          certifications: user.certifications,
        },
        'Reviewed resume profile information saved successfully'
      )
    );
  });

/**
 * Secure Resume File Streaming Endpoint with Ownership & Role Access Control
 * GET /uploads/resumes/:filename or /api/candidate/resume/:filename
 */
export const getSecureResumeFile = asyncHandler(async (req, res) => {
  const { filename } = req.params;
  if (!filename) {
    throw new ApiError(400, 'Filename parameter is required');
  }

  const safeFilename = path.basename(filename);
  const resumeUrl = `/uploads/resumes/${safeFilename}`;
  const filePath = path.join(process.cwd(), 'public', 'uploads', 'resumes', safeFilename);
  const localFileExists = fs.existsSync(filePath);
  const resumeOwner = await User.findOne({
    role: { $in: ['student', 'fresh_graduate', 'experienced', 'professional'] },
    resumeUrl,
  }).select('_id resumeFileName +resumeCloudinaryPublicId');

  let authorized = req.user.role === 'admin';
  let cloudinaryPublicId = resumeOwner?.resumeCloudinaryPublicId || '';
  let resumeFileName = resumeOwner?.resumeFileName || safeFilename;

  if (req.user.role === 'admin' && !cloudinaryPublicId) {
    const application = await Application.findOne({ resumeUrl }).select(
      '+resumeCloudinaryPublicId resumeFileName'
    );
    cloudinaryPublicId = application?.resumeCloudinaryPublicId || '';
    resumeFileName = application?.resumeFileName || resumeFileName;
  }

  if (
    ['student', 'fresh_graduate', 'experienced', 'professional'].includes(
      req.user.role
    ) &&
    req.user.resumeUrl === resumeUrl
  ) {
    authorized = true;
    const candidate = await User.findById(req.user._id).select(
      'resumeFileName +resumeCloudinaryPublicId'
    );
    cloudinaryPublicId =
      candidate?.resumeCloudinaryPublicId || cloudinaryPublicId;
    resumeFileName = candidate?.resumeFileName || resumeFileName;
  }

  if (req.user.role === 'employer') {
    const employerJobs = await Job.find({ employer: req.user._id }).select('_id');
    const jobIds = employerJobs.map((j) => j._id);
    const applicationCriteria = [{ resumeUrl }];
    if (resumeOwner?._id) {
      applicationCriteria.push({ applicant: resumeOwner._id });
    }

    const application = await Application.findOne({
      job: { $in: jobIds },
      $or: applicationCriteria,
    }).select('+resumeCloudinaryPublicId resumeFileName');

    if (application) {
      authorized = true;
      cloudinaryPublicId =
        application.resumeCloudinaryPublicId || cloudinaryPublicId;
      resumeFileName = application.resumeFileName || resumeFileName;
    }
  }

  if (!authorized) {
    throw new ApiError(
      403,
      'Access Denied: You do not have permission to view or download this candidate resume'
    );
  }

  if (localFileExists) {
    return res.sendFile(filePath);
  }

  if (!cloudinaryPublicId) {
    throw new ApiError(404, 'The requested resume document could not be found');
  }

  const deliveryUrl = getAuthenticatedResumeDeliveryUrl(cloudinaryPublicId);
  const cloudinaryResponse = await fetch(deliveryUrl);
  if (!cloudinaryResponse.ok) {
    throw new ApiError(
      cloudinaryResponse.status === 404 ? 404 : 502,
      'Cloudinary could not deliver the requested resume document'
    );
  }

  const fileBuffer = Buffer.from(await cloudinaryResponse.arrayBuffer());
  const safeDownloadName = path
    .basename(resumeFileName)
    .replace(/[\r\n"]/g, '_');

  res.set({
    'Content-Type':
      cloudinaryResponse.headers.get('content-type') ||
      'application/octet-stream',
    'Content-Disposition': `inline; filename="${safeDownloadName}"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  return res.status(200).send(fileBuffer);
});

export const updateResume = asyncHandler(async (req, res) => {
  const { resumeFileName, resumeFileSize, resumeUrl } = req.body;

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  if (resumeFileName) user.resumeFileName = resumeFileName;
  if (resumeFileSize) user.resumeFileSize = resumeFileSize;
  if (resumeUrl) user.resumeUrl = resumeUrl;
  user.resumeUploadedAt = new Date();

  await user.save();

  const { atsAnalysis } = await callPythonAiCandidateEvaluation(user);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        resumeFileName: user.resumeFileName,
        resumeFileSize: user.resumeFileSize,
        resumeUrl: user.resumeUrl,
        resumeUploadedAt: user.resumeUploadedAt,
        atsAnalysis,
      },
      atsAnalysis
        ? 'Candidate resume synchronized and analyzed'
        : 'Candidate resume synchronized; AI analysis is currently unavailable'
    )
  );
});


export const deleteResume = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.resumeUrl = '';
  user.resumeCloudinaryPublicId = '';
  user.resumeFileName = '';
  user.resumeFileSize = '';
  user.resumeUploadedAt = null;

  await user.save();

  const { atsAnalysis } = await callPythonAiCandidateEvaluation(user);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        resumeFileName: '',
        resumeFileSize: '',
        resumeUrl: '',
        resumeUploadedAt: null,
        atsAnalysis,
      },
      'Resume removed successfully from candidate profile'
    )
  );
});

export const getResumeAnalysis = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select(
    '+resumeCloudinaryPublicId'
  );
  if (!user) throw new ApiError(404, 'Candidate not found');

  let atsAnalysis = null;
  if (user.resumeCloudinaryPublicId) {
    const deliveryUrl = getAuthenticatedResumeDeliveryUrl(
      user.resumeCloudinaryPublicId
    );
    const cloudinaryResponse = await fetch(deliveryUrl);
    if (!cloudinaryResponse.ok) {
      throw new ApiError(
        502,
        'Cloudinary could not provide the resume for analysis'
      );
    }

    const fileBuffer = Buffer.from(await cloudinaryResponse.arrayBuffer());
    const fileScan = await callPythonAiResumeFileScan(
      user,
      fileBuffer,
      user.resumeFileName || 'resume.pdf'
    );
    atsAnalysis = fileScan?.atsAnalysis || null;
  } else if (user.resumeUrl && user.resumeUrl.startsWith('/uploads/')) {
    const diskPath = path.join(process.cwd(), user.resumeUrl.replace(/^\//, ''));
    const fileScan = await callPythonAiResumeFileScan(user, diskPath, user.resumeFileName || 'resume.pdf');
    if (fileScan?.atsAnalysis) {
      atsAnalysis = fileScan.atsAnalysis;
    }
  }

  if (!atsAnalysis) {
    const profileEval = await callPythonAiCandidateEvaluation(user);
    atsAnalysis = profileEval.atsAnalysis;
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        atsAnalysis,
        atsAnalysis
          ? 'ATS diagnostic evaluation report generated successfully'
          : 'ATS diagnostic evaluation is currently unavailable'
      )
    );
});

export const getMultiDeptBenchmark = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id || req.user._id).lean();
  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  const openJobs = await Job.find({ status: 'Open' }).lean();
  if (!openJobs || openJobs.length === 0) {
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          benchmark_count: 0,
          candidate_name: user.name,
          candidate_department: user.department || '',
          results: [],
        },
        'No open jobs found in database to benchmark against'
      )
    );
  }

  // Group open jobs by department and pick the best-fit job per department for this candidate
  const deptBestMap = new Map();

  for (const job of openJobs) {
    const deptName = job.department || '';
    const match = calculate503020Match(user, job);
    const score = typeof match.matchPercentage === 'number' ? match.matchPercentage : 0;

    const existing = deptBestMap.get(deptName);
    if (!existing || score > existing.overall_ats_score) {
      deptBestMap.set(deptName, {
        department: deptName,
        candidate: user.name,
        jobTitle: job.title,
        company: job.company,
        overall_ats_score: score,
        extracted_skills: match.matchedSkills || [],
        missing_skills: match.missingSkills || [],
        breakdown: match.breakdown || null,
      });
    }
  }

  const results = Array.from(deptBestMap.values()).sort(
    (a, b) => b.overall_ats_score - a.overall_ats_score
  );

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        benchmark_count: results.length,
        candidate_name: user.name,
        candidate_department: user.department || '',
        results,
      },
      'Live multi-department benchmark evaluated for your profile'
    )
  );
});

// ==========================================
// 8. Candidate Password Change
// ==========================================

export const changeCandidatePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    throw new ApiError(400, 'Current password and new password are required');
  }

  if (newPassword.length < 8) {
    throw new ApiError(400, 'New password must be at least 8 characters long');
  }

  const user = await User.findById(req.user.id).select('+password');
  if (!user) throw new ApiError(404, 'Candidate not found');

  const isMatch = await user.matchPassword(currentPassword);
  if (!isMatch) {
    throw new ApiError(401, 'Current password is incorrect');
  }

  user.password = newPassword;
  await user.save();

  return res
    .status(200)
    .json(new ApiResponse(200, {}, 'Candidate password updated successfully'));
});

// ==========================================
// 9. Role Matches & AI Skill Gap Engine
// ==========================================

export const getCandidateRoleMatches = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  // 1. Fetch active/open jobs matched to the candidate profile
  const allOpenJobs = await Job.find({ status: 'Open' })
    .populate('employer', 'name email avatar headline companyName')
    .sort({ createdAt: -1 });

  const jobs = getCandidateRoleMatchJobs(allOpenJobs, user);

  // 2. Fetch candidate's applications
  const applications = await Application.find({ applicant: user._id }).select(
    'job status'
  );
  const appliedJobIds = new Set(applications.map((a) => a.job.toString()));

  // 3. Evaluate each job with the same live scorer used by the job feed
  const candidateProfile = user.toObject();
  const matchedRoles = jobs.map((job) => {
    const match = calculate503020Match(user, job);

    // Format salary display
    let salary = 'Competitive Market Salary';
    if (job.salaryRange && (job.salaryRange.min || job.salaryRange.max)) {
      const curr = job.salaryRange.currency || 'PKR';
      if (job.salaryRange.min && job.salaryRange.max) {
        salary = `${job.salaryRange.min.toLocaleString()} - ${job.salaryRange.max.toLocaleString()} ${curr}`;
      } else if (job.salaryRange.min) {
        salary = `Starting from ${job.salaryRange.min.toLocaleString()} ${curr}`;
      } else {
        salary = `Up to ${job.salaryRange.max.toLocaleString()} ${curr}`;
      }
    }

    const isApplied = appliedJobIds.has(job._id.toString());

    return {
      id: job._id,
      _id: job._id,
      title: job.title,
      company: job.company,
      department: job.department,
      category: job.category,
      jobType: job.jobType,
      employmentType: job.jobType,
      location: job.location,
      workMode: job.workMode,
      description: job.description,
      salary,
      salaryRange: job.salaryRange,
      status: job.status,
      applicantsCount: job.applicantsCount || 0,
      postedTime: job.createdAt
        ? new Date(job.createdAt).toLocaleDateString()
        : 'Recently',
      createdAt: job.createdAt,
      matchPercentage: match.matchPercentage,
      matchedSkills: match.matchedSkills,
      missingSkills: match.missingSkills,
      breakdown: match.breakdown,
      isApplied,
      employer: {
        id: job.employer?._id,
        name: job.employer?.name || job.company,
        avatar: job.employer?.avatar || '',
      },
    };
  });

  // Sort strictly by highest compatibility first
  matchedRoles.sort(
    (a, b) => (b.matchPercentage ?? -1) - (a.matchPercentage ?? -1)
  );

  // 4. Dynamic Skill Gap Roadmap
  // Aggregate missing skills across top 10 recommended roles
  const top10 = matchedRoles.slice(0, 10);
  const skillFrequency = {};
  const skillDisplayNames = {};
  const skillRoleMap = {};

  top10.forEach((role) => {
    (role.missingSkills || []).forEach((skill) => {
      const normalized = skill.trim().toLowerCase();
      skillFrequency[normalized] = (skillFrequency[normalized] || 0) + 1;
      if (!skillDisplayNames[normalized]) {
        skillDisplayNames[normalized] = skill.trim();
      }
      if (!skillRoleMap[normalized]) {
        skillRoleMap[normalized] = [];
      }
      if (!skillRoleMap[normalized].includes(role.title)) {
        skillRoleMap[normalized].push(role.title);
      }
    });
  });

  const sortedMissingSkills = Object.keys(skillFrequency).sort(
    (a, b) => skillFrequency[b] - skillFrequency[a]
  );

  const jobsById = new Map(jobs.map((job) => [job._id.toString(), job]));
  const skillGaps = sortedMissingSkills.slice(0, 3).map((skillKey, idx) => {
    const skillName = skillDisplayNames[skillKey];
    const count = skillFrequency[skillKey];
    const unlockedRoles = skillRoleMap[skillKey] || [];
    const affectedRoles = top10.filter((role) =>
      role.missingSkills.some((skill) => skill.trim().toLowerCase() === skillKey)
    );
    const hypotheticalCandidate = {
      ...candidateProfile,
      skills: [...(candidateProfile.skills || []), { name: skillName }],
    };
    const impactPoints = Math.max(
      0,
      ...affectedRoles.map((role) => {
        const job = jobsById.get(role.id.toString());
        const projectedMatch = calculate503020Match(
          hypotheticalCandidate,
          job
        ).matchPercentage;
        return Math.max(0, (projectedMatch ?? role.matchPercentage) - role.matchPercentage);
      })
    );

    return {
      id: `gap-${idx + 1}`,
      skill: skillName,
      impact: `+${impactPoints} points on a relevant match`,
      rolesUnlocked: `${count} relevant role${count > 1 ? 's' : ''} (${unlockedRoles.slice(0, 2).join(', ')})`,
      category: user.department || '',
      resource: 'Add this skill to your profile after gaining it to update your matches.',
    };
  });

  // When no jobs exist in DB or no missing skills identified, keep skillGaps clean empty [] (Zero mock / fake skills)
  const topScore = matchedRoles.length > 0 ? (matchedRoles[0]?.matchPercentage || 0) : 0;
  const avgScore =
    matchedRoles.length > 0
      ? Math.round(
          matchedRoles.reduce((acc, r) => acc + r.matchPercentage, 0) /
            matchedRoles.length
        )
      : 0;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        jobs: matchedRoles,
        roles: matchedRoles,
        skillGaps,
        topScore,
        averageScore: avgScore,
        totalMatches: matchedRoles.length,
        candidateProfile: {
          name: user.name,
          role: user.role,
          department: user.department,
          skillsCount: candidateProfile.skills?.length || 0,
        },
      },
      'Candidate role matches and skill gap roadmap generated successfully'
    )
  );
});
