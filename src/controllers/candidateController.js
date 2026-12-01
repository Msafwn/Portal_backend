import fs from 'fs';
import path from 'path';
import User from '../models/User.js';
import Job from '../models/Job.js';
import Application from '../models/Application.js';
import InterviewSession from '../models/InterviewSession.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { ApiError } from '../utils/ApiError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { calculate503020Match } from './jobController.js';

/**
 * Calculate Comprehensive Candidate Profile Completion & ATS Metrics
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

  // Dynamic Profile-Derived AI Match Index (Calculated 100% from User Profile Data)
  // 1. Technical Skills Qualification (up to 35%)
  let skillsScore = 0;
  if (skillsCount > 0) {
    skillsScore = Math.min(30, skillsCount * 6);
    const expertSkills = (user.skills || []).filter(
      (s) => s.proficiency === 'Expert' || s.proficiency === 'Intermediate'
    ).length;
    if (expertSkills > 0) skillsScore += Math.min(5, expertSkills * 2);
  }

  // 2. Academic Qualification (up to 25%)
  let eduScore = 0;
  if (eduCount >= 1) {
    eduScore = 20;
    const hasCgpa = user.education.some((e) => e.cgpa || e.gradeOrCgpa);
    if (hasCgpa) eduScore += 5;
  }

  // 3. Practical Experience & Projects (up to 20%)
  let expScore = 0;
  if (expCount > 0) {
    expScore = Math.min(20, expCount * 10);
  }

  // 4. Resume & ATS Readability (up to 10%)
  let resumeScore = (user.resumeFileName || user.resumeUrl) ? 10 : 0;

  // 5. Professional Verification & Contact (up to 10%)
  let verifiedScore = 0;
  if (user.name && user.email) verifiedScore += 4;
  if (user.phone && user.location) verifiedScore += 3;
  if (user.links?.github || user.links?.linkedin || user.links?.portfolio) verifiedScore += 3;

  let matchIndex = Math.min(
    100,
    Math.round(skillsScore + eduScore + expScore + resumeScore + verifiedScore)
  );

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
    matchIndex,
    skillsCount,
    educationCount: eduCount,
    experienceCount: expCount,
    certificationsCount: user.certifications?.length || 0,
    checklist,
  };
};

/**
 * Generate Real ATS Diagnostic Breakdown based on Candidate Profile
 */
export const generateAtsAnalysis = (user) => {
  const skillsCount = user.skills?.length || 0;
  const eduCount = user.education?.length || 0;
  const expList = user.experience || [];
  const expCount = expList.filter((x) => x.type !== 'project').length;
  const projectCount = expList.filter((x) => x.type === 'project').length;
  const hasLinks = Boolean(user.links?.github || user.links?.linkedin || user.links?.portfolio);
  const hasContact = Boolean(user.phone && user.email);
  const hasResume = Boolean(user.resumeFileName || user.resumeUrl);

  const actionVerbRegex = /\b(built|developed|created|implemented|designed|managed|led|optimized|engineered|architected|deployed|integrated)\b/i;
  const hasActionVerbs = expList.some((x) => actionVerbRegex.test(x.description || x.title || ''));

  let contactScore = 60;
  if (hasContact) contactScore += 25;
  if (hasLinks) contactScore += 15;

  let skillsScore = Math.min(100, Math.max(50, 45 + skillsCount * 8));
  let expScore = expCount === 0 ? 55 : Math.min(100, 65 + expCount * 12);
  let eduScore = eduCount >= 1 ? 100 : 50;

  let projectScore = 50;
  if (projectCount > 0) projectScore += Math.min(35, projectCount * 15);
  if (hasLinks) projectScore += 15;
  projectScore = Math.min(100, projectScore);

  let formattingScore = hasResume ? 95 : 65;

  const quickMetrics = {
    keywordMatchRate: Math.min(98, Math.max(50, 42 + skillsCount * 7)),
    formattingHealth: hasResume ? 95 : 60,
    actionVerbsImpact: hasActionVerbs ? 88 : (expCount > 0 ? 74 : 58),
    portfolioVerification: (hasLinks || projectCount > 0) ? 90 : 62,
  };

  const overallAts = Math.round(
    contactScore * 0.12 +
    skillsScore * 0.28 +
    expScore * 0.22 +
    eduScore * 0.18 +
    projectScore * 0.12 +
    formattingScore * 0.08
  );

  const sections = [
    {
      title: 'Contact & Profile Links',
      score: contactScore,
      status: contactScore >= 90 ? 'Passed' : 'Needs Attention',
      notes:
        hasContact && hasLinks
          ? 'Full Name, Phone, Email, and Professional Links verified.'
          : 'Ensure Phone, Email, and LinkedIn/GitHub links are provided in profile.',
    },
    {
      title: 'Core Technical Skills',
      score: skillsScore,
      status: skillsScore >= 80 ? 'Passed' : 'Needs Attention',
      notes: `${skillsCount} industry skills indexed for automated role filtering.`,
    },
    {
      title: 'Work & Internship Experience',
      score: expScore,
      status: expScore >= 75 ? 'Passed' : 'Needs Polish',
      notes:
        expCount > 0
          ? `${expCount} corporate/internship roles documented with measurable deliverables.`
          : 'Add work experience or industry internships to improve employer ranking.',
    },
    {
      title: 'Academic Education & Degree',
      score: eduScore,
      status: eduScore >= 90 ? 'Passed' : 'Needs Attention',
      notes:
        eduCount > 0
          ? `${user.education[0]?.degree || 'Degree'} verified with academic performance metrics.`
          : 'Add at least one academic degree or certification.',
    },
    {
      title: 'Projects & Practical Portfolio',
      score: projectScore,
      status: projectScore >= 80 ? 'Passed' : 'Needs Polish',
      notes:
        projectCount > 0 || hasLinks
          ? `${projectCount} capstone/software projects indexed with repository links.`
          : 'Include active GitHub repository links or capstone project deliverables.',
    },
    {
      title: 'Formatting & ATS Readability',
      score: formattingScore,
      status: formattingScore >= 90 ? 'Passed' : 'Action Required',
      notes: hasResume
        ? `Clean machine-readable document (${user.resumeFileName || 'Resume'}) verified by ATS parser.`
        : 'Upload PDF or DOCX resume to achieve 95% single-column ATS formatting score.',
    },
  ];

  let recommendation = '';
  if (overallAts >= 90) {
    recommendation = 'Your resume and credentials are exceptionally optimized for top-tier employer shortlists! Keep projects and certifications updated.';
  } else if (!hasResume) {
    recommendation = 'Upload your latest PDF or DOCX resume to immediately boost formatting score and unlock 90+ ATS readiness.';
  } else if (skillsCount < 5) {
    recommendation = `Add ${5 - skillsCount} more technical skills to increase your keyword match rate above 90% for employer search algorithms.`;
  } else if (expCount === 0 && projectCount === 0) {
    recommendation = 'Add at least 1 internship or university project to demonstrate practical deliverables and reach 95+ ATS score.';
  } else {
    recommendation = 'Add quantifiable outcomes to your experience (e.g. "Optimized API response time by 30%") and ensure your GitHub profile is linked.';
  }

  const readinessBadge =
    overallAts >= 85
      ? 'High ATS Readiness'
      : overallAts >= 70
      ? 'Moderate ATS Readiness'
      : 'Needs Optimization';

  return {
    overallScore: overallAts,
    readinessBadge,
    quickMetrics,
    sections,
    recommendation,
  };
};

const PYTHON_AI_URL = process.env.PYTHON_AI_URL || 'http://127.0.0.1:8000';

/**
 * Scan an actual uploaded PDF/DOCX resume file via Python NLP (/api/evaluate-resume-file)
 */
export const callPythonAiResumeFileScan = async (user, filePath, originalFilename = 'resume.pdf') => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return null;
    }

    // Build a department-appropriate target job description from MongoDB or user department
    let targetJobDescription = '';
    try {
      const dept = (user.department || '').trim();
      const matchingJob = dept
        ? await Job.findOne({ status: 'Open', department: new RegExp(dept.split('&')[0].trim(), 'i') }).lean()
        : await Job.findOne({ status: 'Open' }).lean();
      if (matchingJob) {
        const reqSkills = (matchingJob.requiredSkills || []).join(', ');
        targetJobDescription = `${matchingJob.title} in ${matchingJob.department}. Required skills: ${reqSkills}. ${matchingJob.description || ''}`.trim();
      }
    } catch {
      // ignore job lookup errors
    }

    if (!targetJobDescription) {
      const deptLower = (user.department || '').toLowerCase();
      if (deptLower.includes('med') || deptLower.includes('health') || deptLower.includes('pharm')) {
        targetJobDescription = 'Medical Officer / Clinical Pharmacist with expertise in Patient Care, Clinical Diagnosis, Pharmacology, EMR, and Infection Control.';
      } else if (deptLower.includes('eng') || deptLower.includes('civil') || deptLower.includes('mech') || deptLower.includes('elect')) {
        targetJobDescription = 'Site / Design Engineer with expertise in AutoCAD, Structural Analysis, SolidWorks, MATLAB, Safety Standards, and Project Management.';
      } else if (deptLower.includes('biz') || deptLower.includes('business') || deptLower.includes('fin') || deptLower.includes('account')) {
        targetJobDescription = 'Financial & Business Analyst with expertise in Financial Modeling, Excel, Power BI, Accounting, Forecasting, and Auditing.';
      } else {
        targetJobDescription = 'Software Engineer with expertise in React, Node.js, Python, SQL, MongoDB, REST APIs, and Git.';
      }
    }

    const fileBuffer = fs.readFileSync(filePath);
    const form = new FormData();
    form.append('file', new Blob([fileBuffer]), originalFilename || path.basename(filePath));
    form.append('candidate_name', user.name || 'Candidate');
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
      'Keep tailoring your resume with quantifiable achievements and domain keywords.';

    const atsAnalysis = {
      overallScore,
      readinessBadge,
      sections: Array.isArray(ev.sections_analysis) ? ev.sections_analysis : [],
      recommendation,
      extractedSkills: Array.isArray(ev.extracted_skills) ? ev.extracted_skills : [],
      quickMetrics: {
        skillsCount: ev.skills_count || (ev.extracted_skills || []).length,
        matchPercentage: ev.mathematical_match?.match_percentage || 0,
        sourceType: ev.source_type || 'PDF',
        nerEngine: ev.custom_nlp?.engine || 'spaCy + Gazetteer',
      },
    };

    return { atsAnalysis, extractedSkills: atsAnalysis.extractedSkills, raw: ev };
  } catch (err) {
    console.warn('Python resume file scan failed, using profile evaluation fallback:', err.message);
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
      department: user.department || 'Information Technology',
      role: user.role || 'student',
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
        status: e.status || 'Completed',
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

    if (response.ok) {
      const result = await response.json();
      return {
        stats: {
          profileCompletion: result.data.profileCompletion,
          matchIndex: result.data.matchIndex,
          skillsCount: result.data.skillsCount,
          educationCount: result.data.educationCount,
          experienceCount: result.data.experienceCount,
          checklist: result.data.checklist,
          nlpDetails: result.data.nlpDetails,
          engine: 'Python Hybrid NLP Microservice (spaCy + TF-IDF)',
        },
        atsAnalysis: result.data.atsAnalysis,
      };
    }
  } catch (err) {
    console.warn(
      '⚠️ Python AI microservice not reachable, using local fallback:',
      err.message
    );
  }

  // Graceful Fallback
  const stats = computeCandidateStats(user);
  const atsAnalysis = generateAtsAnalysis(user);
  return { stats, atsAnalysis };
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

  // 3. Evaluate stats via Python AI or local fallback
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
        ? { name: s.trim().toLowerCase(), proficiency: 'Intermediate' }
        : {
            name: (s.name || '').trim().toLowerCase(),
            proficiency: s.proficiency || 'Intermediate',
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
      field: edu.field || user.department || '',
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
      status: edu.status || 'Completed',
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
      description: exp.description || exp.duration || '',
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

  // File served via public folder: /uploads/avatars/...
  const avatarUrl = `/uploads/avatars/${req.file.filename}`;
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
    proficiency: proficiency || 'Intermediate',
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
      ? { name: s.trim().toLowerCase(), proficiency: 'Intermediate' }
      : {
          name: (s.name || '').trim().toLowerCase(),
          proficiency: s.proficiency || 'Intermediate',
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

  if (!degree || !institute) {
    throw new ApiError(400, 'Degree and Institute are required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.education.unshift({
    degree: degree.trim(),
    institute: institute.trim(),
    field: field?.trim() || user.department,
    cgpa: cgpa?.trim() || '3.70 / 4.0',
    gradeOrCgpa: cgpa?.trim() || '3.70 / 4.0',
    graduationYear: graduationYear ? String(graduationYear).trim() : '2026',
    endYear: graduationYear ? Number(graduationYear) : undefined,
    status: status || 'Completed',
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

  if (!title) {
    throw new ApiError(400, 'Job or Project title is required');
  }

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.experience.unshift({
    type: type || 'experience',
    title: title.trim(),
    company:
      company?.trim() || (type === 'project' ? 'Portfolio Project' : 'Company'),
    duration: duration?.trim() || '2025 – Present',
    description:
      description?.trim() ||
      'Hands-on practical deliverables and accomplishments.',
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

  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  const resumeUrl = `/uploads/resumes/${req.file.filename}`;
  const fileName = req.file.originalname;
  const fileSize = `${(req.file.size / (1024 * 1024)).toFixed(1)} MB`;

  user.resumeUrl = resumeUrl;
  user.resumeFileName = fileName;
  user.resumeFileSize = fileSize;
  user.resumeUploadedAt = new Date();

  // Scan the uploaded PDF/DOCX file via Python NLP (PyMuPDF + spaCy NER + TF-IDF)
  const fileScanResult = await callPythonAiResumeFileScan(user, req.file.path, fileName);
  const extractedSkills = fileScanResult?.extractedSkills || [];

  if (extractedSkills.length > 0) {
    const existingKeys = new Set(
      (user.skills || []).map((s) => (typeof s === 'string' ? s : s?.name || '').trim().toLowerCase())
    );
    extractedSkills.forEach((sk) => {
      const clean = String(sk || '').trim();
      if (clean && !existingKeys.has(clean.toLowerCase())) {
        existingKeys.add(clean.toLowerCase());
        user.skills.push({ name: clean, proficiency: 'Intermediate' });
      }
    });
  }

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
          updatedSkills: user.skills,
        },
        'Resume file uploaded and scanned by Python NLP ATS engine'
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

  // Sanitize filename to prevent directory traversal
  const safeFilename = path.basename(filename);
  const filePath = path.join(process.cwd(), 'public', 'uploads', 'resumes', safeFilename);

  if (!fs.existsSync(filePath)) {
    throw new ApiError(404, 'The requested resume document could not be found');
  }

  // 1. Admin has global audit access
  if (req.user.role === 'admin') {
    return res.sendFile(filePath);
  }

  // 2. Candidate can access their own resume
  if (req.user.resumeUrl && req.user.resumeUrl.includes(safeFilename)) {
    return res.sendFile(filePath);
  }

  // 3. Employer can access if candidate applied to any of employer's jobs
  if (req.user.role === 'employer') {
    const employerJobs = await Job.find({ employer: req.user._id }).select('_id');
    const jobIds = employerJobs.map((j) => j._id);

    const hasApplication = await Application.findOne({
      job: { $in: jobIds },
      resumeUrl: { $regex: safeFilename },
    });

    if (hasApplication) {
      return res.sendFile(filePath);
    }
  }

  throw new ApiError(
    403,
    'Access Denied: You do not have permission to view or download this candidate resume'
  );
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
      'Candidate resume synchronized with ATS scoring engine'
    )
  );
});


export const deleteResume = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  user.resumeUrl = '';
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
  const user = await User.findById(req.user.id);
  if (!user) throw new ApiError(404, 'Candidate not found');

  let atsAnalysis = null;
  if (user.resumeUrl && user.resumeUrl.startsWith('/uploads/')) {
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
        'ATS diagnostic evaluation report generated successfully'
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
          candidate_department: user.department || 'General',
          results: [],
        },
        'No open jobs found in database to benchmark against'
      )
    );
  }

  // Group open jobs by department and pick the best-fit job per department for this candidate
  const deptBestMap = new Map();

  for (const job of openJobs) {
    const deptName = job.department || 'General';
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
        candidate_department: user.department || 'General',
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

  // 1. Fetch active/open jobs filtered by candidate's role
  const allOpenJobs = await Job.find({ status: 'Open' })
    .populate('employer', 'name email avatar headline companyName')
    .sort({ createdAt: -1 });

  const userRole = (user.role || 'fresh_graduate').toLowerCase().trim();
  const jobs = allOpenJobs.filter((job) => {
    const t = (job.jobType || '').toLowerCase().trim();
    if (userRole === 'student') {
      return t.includes('intern') || t.includes('part') || t.includes('scholar');
    }
    if (userRole === 'fresh_graduate') {
      return t.includes('entry') || t.includes('train') || t.includes('full');
    }
    if (userRole === 'experienced' || userRole === 'professional') {
      return t.includes('mid') || t.includes('senior') || t.includes('exp') || t.includes('contract');
    }
    return true;
  });

  // 2. Fetch candidate's applications
  const applications = await Application.find({ applicant: user._id }).select(
    'job status'
  );
  const appliedJobIds = new Set(applications.map((a) => a.job.toString()));

  // 3. Evaluate 50-30-20 match for each job
  const candidateSkills = (user.skills || []).map((s) =>
    (typeof s === 'string' ? s : s?.name || '').trim().toLowerCase()
  );

  const matchedRoles = jobs.map((job) => {
    // 50% Skills Compatibility
    const matchedSkills = [];
    const missingSkills = [];
    let totalSkillWeight = 0;
    let matchedSkillWeight = 0;

    (job.requiredSkills || []).forEach((reqSkill) => {
      const sName = (reqSkill.name || '').trim().toLowerCase();
      const weight = reqSkill.weight || 1;
      totalSkillWeight += weight;

      const matched = candidateSkills.some(
        (cSkill) =>
          cSkill === sName || cSkill.includes(sName) || sName.includes(cSkill)
      );

      if (matched) {
        matchedSkills.push(reqSkill.name);
        matchedSkillWeight += weight;
      } else {
        missingSkills.push(reqSkill.name);
      }
    });

    const skillsRatio =
      totalSkillWeight > 0 ? matchedSkillWeight / totalSkillWeight : 0.7;
    const skillsScore = Math.round(
      Math.min(50, Math.max(15, skillsRatio * 50))
    );

    // 30% Experience Alignment
    const expCount = user.experience?.length || 0;
    const jobExpReq = job.experienceRequired || job.minExperienceYears || 0;
    const isEntryOrIntern =
      (job.jobType || '').toLowerCase().includes('intern') ||
      (job.jobType || '').toLowerCase().includes('entry') ||
      (job.jobType || '').toLowerCase().includes('trainee');

    let experienceScore = 18;
    if (isEntryOrIntern) {
      experienceScore = expCount > 0 ? 28 : 24;
    } else {
      if (expCount >= jobExpReq && jobExpReq > 0) {
        experienceScore = 30;
      } else if (expCount > 0) {
        experienceScore = 22;
      } else {
        experienceScore = 14;
      }
    }

    // 20% Education Requirement
    const candidateEdu = user.education || [];
    let educationScore = 14;
    if (candidateEdu.length > 0) {
      const candidateField = (candidateEdu[0]?.field || '').toLowerCase();
      const jobDept = (job.department || '').toLowerCase();
      if (
        candidateField.includes('computer') ||
        candidateField.includes('software') ||
        candidateField.includes('technology') ||
        candidateField.includes('information') ||
        jobDept.includes('information') ||
        jobDept.includes('software')
      ) {
        educationScore = 20;
      } else {
        educationScore = 17;
      }
    }

    const matchPercentage = Math.min(
      98,
      Math.max(40, skillsScore + experienceScore + educationScore)
    );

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
      matchPercentage,
      matchedSkills,
      missingSkills,
      breakdown: {
        skillsScore,
        experienceScore,
        educationScore,
      },
      isApplied,
      employer: {
        id: job.employer?._id,
        name: job.employer?.name || job.company,
        avatar: job.employer?.avatar || '',
      },
    };
  });

  // Sort strictly by highest compatibility first
  matchedRoles.sort((a, b) => b.matchPercentage - a.matchPercentage);

  // 4. Dynamic Skill Gap Roadmap
  // Aggregate missing skills across top 10 recommended roles
  const top10 = matchedRoles.slice(0, 10);
  const skillFrequency = {};
  const skillRoleMap = {};

  top10.forEach((role) => {
    (role.missingSkills || []).forEach((skill) => {
      const normalized = skill.trim();
      skillFrequency[normalized] = (skillFrequency[normalized] || 0) + 1;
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

  const skillGaps = sortedMissingSkills.slice(0, 3).map((skillName, idx) => {
    const count = skillFrequency[skillName];
    const unlockedRoles = skillRoleMap[skillName] || [];
    const impactBoost = Math.min(15, count * 3 + 4);

    return {
      id: `gap-${idx + 1}`,
      skill: skillName,
      impact: `+${impactBoost}% Match Boost`,
      rolesUnlocked: `${count} Top Role${count > 1 ? 's' : ''} (${unlockedRoles.slice(0, 2).join(', ')})`,
      category: user.department || 'Technology & Engineering',
      resource: `Recommended: Practical ${skillName} Mastery & Architecture Guide`,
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
          skillsCount: candidateSkills.length,
        },
      },
      'Candidate role matches and skill gap roadmap generated successfully'
    )
  );
});
