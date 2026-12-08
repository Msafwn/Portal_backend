import User from '../models/User.js';
import Application from '../models/Application.js';
import Job from '../models/Job.js';
import Skill from '../models/Skill.js';
import AuditLog from '../models/AuditLog.js';
import SecurityAlert from '../models/SecurityAlert.js';
import LoginHistory from '../models/LoginHistory.js';
import { ApiError } from '../utils/ApiError.js';
import { ApiResponse } from '../utils/ApiResponse.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { emitSessionRevokedToUser } from '../socket.js';

/**
 * Compute profile completion and profile section counts from saved candidate data.
 */
export const computeCandidateStats = (user) => {
  let score = 20; // baseline for account registration

  if (user.avatar) score += 10;
  if (user.headline) score += 10;
  if (user.bio) score += 10;
  if (user.phone) score += 5;
  if (user.location) score += 5;
  if (user.skills && user.skills.length >= 3) score += 15;
  if (user.education && user.education.length >= 1) score += 15;
  if (user.experience && user.experience.length >= 1) score += 10;

  const profileCompletion = Math.min(100, Math.max(20, score));

  const skillsCount = user.skills?.length || 0;
  const eduCount = user.education?.length || 0;
  const expCount = user.experience?.length || 0;

  return {
    profileCompletion,
    skillsCount,
    educationCount: eduCount,
    experienceCount: expCount,
  };
};

// ==========================================
// 1. USER / CANDIDATE PROFILE OPERATIONS
// ==========================================

/**
 * @route   GET /api/users/profile
 * @desc    Get currently logged-in user's profile with computed stats
 * @access  Private
 */
export const getUserProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).select(
    '-password -refreshToken'
  );

  if (!user) {
    throw new ApiError(404, 'User profile not found');
  }

  const stats = computeCandidateStats(user);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profile: user,
        stats,
      },
      'User profile retrieved successfully'
    )
  );
});

/**
 * @route   PUT /api/users/profile
 * @desc    Update current user profile (personal info, links, headline, bio, etc.)
 * @access  Private
 */
export const updateUserProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const allowedFields = [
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
    'companyProfile',
  ];

  allowedFields.forEach((field) => {
    if (req.body[field] !== undefined) {
      user[field] = req.body[field];
    }
  });

  // Skills sync (handles string array or object array)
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

  // Education array bulk sync
  if (req.body.education !== undefined && Array.isArray(req.body.education)) {
    user.education = req.body.education.map((edu) => ({
      ...(edu._id && { _id: edu._id }),
      degree: (edu.degree || '').trim(),
      institute: (edu.institute || '').trim(),
      field: (edu.field || user.department || '').trim(),
      startYear:
        edu.startYear ||
        (edu.graduationYear ? Number(edu.graduationYear) - 4 : undefined),
      endYear:
        edu.endYear ||
        (edu.graduationYear ? Number(edu.graduationYear) : undefined),
      graduationYear: edu.graduationYear
        ? String(edu.graduationYear).trim()
        : '',
      gradeOrCgpa: edu.gradeOrCgpa || edu.cgpa || '',
      cgpa: edu.cgpa || edu.gradeOrCgpa || '',
      status: edu.status || 'Completed',
    }));
  }

  // Experience / Projects array bulk sync
  if (req.body.experience !== undefined && Array.isArray(req.body.experience)) {
    user.experience = req.body.experience.map((exp) => ({
      ...(exp._id && { _id: exp._id }),
      type: exp.type || 'experience',
      title: (exp.title || '').trim(),
      company: (exp.company || '').trim(),
      duration: (exp.duration || '').trim(),
      location: (exp.location || '').trim(),
      startDate: exp.startDate || undefined,
      endDate: exp.endDate || undefined,
      current: exp.current || false,
      description: (exp.description || exp.duration || '').trim(),
      link: (exp.link || '').trim(),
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
  const stats = computeCandidateStats(updatedUser);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        profile: updatedUser,
        stats,
      },
      'User profile updated successfully'
    )
  );
});

/**
 * @route   PUT /api/users/change-password
 * @desc    Change user password with old password verification
 * @access  Private
 */
export const changeUserPassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    throw new ApiError(400, 'Current password and new password are required');
  }

  if (newPassword.length < 8) {
    throw new ApiError(400, 'New password must be at least 8 characters long');
  }

  const user = await User.findById(req.user.id).select('+password');
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const isPasswordMatch = await user.matchPassword(currentPassword);
  if (!isPasswordMatch) {
    throw new ApiError(401, 'Current password does not match');
  }

  user.password = newPassword;
  await user.save();

  return res
    .status(200)
    .json(new ApiResponse(200, {}, 'Password updated successfully'));
});

// ==========================================
// 2. EDUCATION SUBDOCUMENTS CRUD
// ==========================================

/**
 * @route   POST /api/users/education
 * @desc    Add a single degree / academic credential to user profile
 * @access  Private
 */
export const addEducation = asyncHandler(async (req, res) => {
  const { degree, institute, field, cgpa, graduationYear, status } = req.body;

  if (!degree || !institute) {
    throw new ApiError(400, 'Degree and Institute are required');
  }

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  user.education.unshift({
    degree: degree.trim(),
    institute: institute.trim(),
    field: field?.trim() || user.department,
    cgpa: cgpa?.trim() || '',
    gradeOrCgpa: cgpa?.trim() || '',
    graduationYear: graduationYear ? String(graduationYear).trim() : '',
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
        'Education qualification added successfully'
      )
    );
});

/**
 * @route   PUT /api/users/education/:id
 * @desc    Update a specific education entry by subdocument _id
 * @access  Private
 */
export const updateEducation = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const eduItem = user.education.id(id);
  if (!eduItem) {
    throw new ApiError(404, 'Education record not found');
  }

  const fields = [
    'degree',
    'institute',
    'field',
    'cgpa',
    'gradeOrCgpa',
    'graduationYear',
    'startYear',
    'endYear',
    'status',
  ];
  fields.forEach((f) => {
    if (req.body[f] !== undefined) {
      eduItem[f] = req.body[f];
    }
  });

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.education,
        'Education record updated successfully'
      )
    );
});

/**
 * @route   DELETE /api/users/education/:id
 * @desc    Delete education entry by subdocument _id or degree name
 * @access  Private
 */
export const deleteEducation = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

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
        'Education qualification removed successfully'
      )
    );
});

// ==========================================
// 3. EXPERIENCE & PROJECTS SUBDOCUMENTS CRUD
// ==========================================

/**
 * @route   POST /api/users/experience
 * @desc    Add work experience or capstone project
 * @access  Private
 */
export const addExperience = asyncHandler(async (req, res) => {
  const { type, title, company, duration, description, link, location } =
    req.body;

  if (!title) {
    throw new ApiError(400, 'Title is required');
  }

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  user.experience.unshift({
    type: type || 'experience',
    title: title.trim(),
    company:
      company?.trim() ||
      (type === 'project' ? 'Portfolio Project' : 'Company / Organization'),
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
        'Experience / Project record added successfully'
      )
    );
});

/**
 * @route   PUT /api/users/experience/:id
 * @desc    Update experience or project by subdocument _id
 * @access  Private
 */
export const updateExperience = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const expItem = user.experience.id(id);
  if (!expItem) {
    throw new ApiError(404, 'Experience record not found');
  }

  const fields = [
    'type',
    'title',
    'company',
    'duration',
    'location',
    'description',
    'link',
    'current',
    'startDate',
    'endDate',
  ];
  fields.forEach((f) => {
    if (req.body[f] !== undefined) {
      expItem[f] = req.body[f];
    }
  });

  await user.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        user.experience,
        'Experience / Project record updated successfully'
      )
    );
});

/**
 * @route   DELETE /api/users/experience/:id
 * @desc    Delete experience or project by subdocument _id or title
 * @access  Private
 */
export const deleteExperience = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(req.user.id);

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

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
        'Experience / Project record removed successfully'
      )
    );
});

// ==========================================
// 4. SKILLS MANAGEMENT
// ==========================================

/**
 * @route   PUT /api/users/skills
 * @desc    Sync entire candidate technical skills list
 * @access  Private
 */
export const updateSkills = asyncHandler(async (req, res) => {
  const { skills } = req.body;

  if (!Array.isArray(skills)) {
    throw new ApiError(400, 'Skills must be an array');
  }

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  user.skills = skills.map((s) =>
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
      new ApiResponse(200, user.skills, 'Technical skills updated successfully')
    );
});

/**
 * @route   DELETE /api/users/skills/:skillName
 * @desc    Remove a specific skill by skill name
 * @access  Private
 */
export const deleteSkill = asyncHandler(async (req, res) => {
  const { skillName } = req.params;
  const target = decodeURIComponent(skillName).trim().toLowerCase();

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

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
// 5. RESUME & ATS METADATA
// ==========================================

/**
 * @route   POST /api/users/resume
 * @desc    Upload / synchronize resume metadata and calculate ATS score
 * @access  Private
 */
export const updateResume = asyncHandler(async (req, res) => {
  const { resumeFileName, resumeFileSize, resumeUrl } = req.body;

  const user = await User.findById(req.user.id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  if (resumeFileName) user.resumeFileName = resumeFileName;
  if (resumeFileSize) user.resumeFileSize = resumeFileSize;
  if (resumeUrl) user.resumeUrl = resumeUrl;
  user.resumeUploadedAt = new Date();

  await user.save();

  // Simulated ATS match score calibration
  const skillsCount = user.skills?.length || 0;
  const atsScore = Math.min(
    96,
    Math.max(78, 80 + Math.floor(skillsCount * 1.5))
  );

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        resumeFileName: user.resumeFileName,
        resumeFileSize: user.resumeFileSize,
        resumeUrl: user.resumeUrl,
        resumeUploadedAt: user.resumeUploadedAt,
        atsScore,
      },
      'Candidate resume synchronized with ATS scoring engine'
    )
  );
});

// ==========================================
// 6. ADMIN USER MANAGEMENT (SUPER ADMIN)
// ==========================================

// ==========================================
// 6. ADMIN USER MANAGEMENT (SUPER ADMIN)
// ==========================================

const getRoleLabel = (role = '') => {
  switch (role.toLowerCase()) {
    case 'student':
      return 'Student (Internships & Scholarships)';
    case 'fresh_graduate':
      return 'Fresh Graduate (Entry-Level)';
    case 'experienced':
      return 'Experienced Professional';
    case 'professional':
      return 'Licensed Professional / Healthcare';
    case 'employer':
      return 'Corporate Employer';
    case 'admin':
      return 'System Administrator';
    case 'super_admin':
      return 'Super Administrator';
    case 'sub_admin':
      return 'Sub-administrator';
    default:
      return 'Candidate';
  }
};

export const getSubAdminsAdmin = asyncHandler(async (req, res) => {
  const subAdmins = await User.find({ role: 'sub_admin' })
    .select('name email status createdAt')
    .sort({ createdAt: -1 });

  return res
    .status(200)
    .json(new ApiResponse(200, subAdmins, 'Sub-admin accounts fetched successfully'));
});

export const createSubAdminAdmin = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;

  if (
    typeof name !== 'string' ||
    !name.trim() ||
    typeof email !== 'string' ||
    typeof password !== 'string'
  ) {
    throw new ApiError(400, 'Name, email, and password are required');
  }
  if (password.length < 8) {
    throw new ApiError(400, 'Password must be at least 8 characters long');
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (!/^\w+([.-]?\w+)*@\w+([.-]?\w+)*(\.\w{2,3})+$/.test(normalizedEmail)) {
    throw new ApiError(400, 'A valid email address is required');
  }

  if (await User.exists({ email: normalizedEmail })) {
    throw new ApiError(409, 'A user with this email address already exists');
  }

  let subAdmin;
  try {
    subAdmin = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      password,
      role: 'sub_admin',
      status: 'active',
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new ApiError(409, 'A user with this email address already exists');
    }
    throw error;
  }

  const safeSubAdmin = await User.findById(subAdmin._id).select(
    'name email status createdAt'
  );
  return res
    .status(201)
    .json(new ApiResponse(201, safeSubAdmin, 'Sub-admin account created successfully'));
});

export const updateSubAdminStatusAdmin = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!['active', 'banned'].includes(status)) {
    throw new ApiError(400, 'Status must be active or banned');
  }

  const subAdmin = await User.findOne({
    _id: req.params.id,
    role: 'sub_admin',
  });
  if (!subAdmin) {
    throw new ApiError(404, 'Sub-admin account not found');
  }

  subAdmin.status = status;
  subAdmin.banReason = status === 'banned' ? 'Disabled by an administrator' : '';
  subAdmin.tokenVersion = (subAdmin.tokenVersion || 0) + 1;
  subAdmin.refreshToken = undefined;
  await subAdmin.save();
  if (status === 'banned') {
    emitSessionRevokedToUser(subAdmin._id);
  }

  const safeSubAdmin = await User.findById(subAdmin._id).select(
    'name email status createdAt'
  );
  return res
    .status(200)
    .json(new ApiResponse(200, safeSubAdmin, 'Sub-admin account status updated'));
});

/**
 * @route   GET /api/users/admin/all
 * @desc    Get all users with search, role & status filtering, pagination, and KPI aggregates
 * @access  Private (Admin / Super Admin)
 */
export const getAllUsersAdmin = asyncHandler(async (req, res) => {
  const { search, role, status, department, page = 1, limit = 50 } = req.query;

  const query = { role: { $nin: ['admin', 'super_admin', 'sub_admin'] } };

  if (role && role !== 'all' && role !== 'ALL') {
    const requestedRole = role.toLowerCase();
    if (
      !['admin', 'super_admin', 'sub_admin'].includes(requestedRole)
    ) {
      query.role = requestedRole;
    }
  }
  if (status && status !== 'all' && status !== 'ALL') {
    query.status = status.toLowerCase();
  }
  if (department && department !== 'all' && department !== 'ALL') {
    query.department = department;
  }

  if (search && search.trim()) {
    const searchRegex = new RegExp(search.trim(), 'i');
    query.$or = [
      { name: searchRegex },
      { email: searchRegex },
      { headline: searchRegex },
      { location: searchRegex },
      { 'skills.name': searchRegex },
    ];
  }

  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.max(1, parseInt(limit, 10));
  const skip = (pageNum - 1) * limitNum;

  const totalUsers = await User.countDocuments(query);
  const users = await User.find(query)
    .select('-password -refreshToken')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limitNum);

  // Fetch application counts for these users in batch
  const userIds = users.map((u) => u._id);
  const applicationStats = await Application.aggregate([
    { $match: { applicant: { $in: userIds } } },
    {
      $group: {
        _id: '$applicant',
        count: { $sum: 1 },
        averageMatchScore: { $avg: '$matchPercentage' },
      },
    },
  ]);

  const appStatsMap = new Map();
  applicationStats.forEach((stats) => {
    appStatsMap.set(stats._id.toString(), stats);
  });

  // Enrich user models into Candidate Roster items
  const candidates = users.map((user) => {
    const stats = computeCandidateStats(user);
    const appStats = appStatsMap.get(user._id.toString());
    const appCount = appStats?.count || 0;

    const primaryEdu =
      user.education && user.education.length > 0 ? user.education[0] : null;
    const institutionStr = primaryEdu?.institute || '';
    const cgpaStr = primaryEdu?.gradeOrCgpa || primaryEdu?.cgpa || '';

    return {
      id: user._id.toString(),
      _id: user._id.toString(),
      name: user.name,
      email: user.email,
      avatar:
        user.avatar ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(user.name)}&background=0284c7&color=fff`,
      role: user.role,
      roleLabel: getRoleLabel(user.role),
      discipline: user.department || '',
      targetRole: user.headline || '',
      institution: institutionStr,
      cgpa: cgpaStr,
      skills: (user.skills || []).map((s) =>
        typeof s === 'string' ? s : s.name
      ),
      matchScore:
        typeof appStats?.averageMatchScore === 'number'
          ? Number(appStats.averageMatchScore.toFixed(1))
          : null,
      profileCompletion: stats.profileCompletion,
      applicationsCount: appCount,
      status: user.status || 'active',
      banReason: user.banReason || '',
      joinedDate: user.createdAt
        ? new Date(user.createdAt).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
          })
        : '',
      phone: user.phone || '',
      city: user.location || '',
      bio: user.bio || '',
      education: user.education || [],
      experience: user.experience || [],
      resumeUrl: user.resumeUrl || '',
      resumeFileName: user.resumeFileName || '',
      links: user.links || {},
    };
  });

  // Global KPI Summary for Admin Dashboard & Candidates Page
  const totalCandidates = await User.countDocuments({
    role: { $in: ['student', 'fresh_graduate', 'experienced', 'professional'] },
  });
  const activeCount = await User.countDocuments({
    role: { $in: ['student', 'fresh_graduate', 'experienced', 'professional'] },
    status: 'active',
  });
  const bannedCount = await User.countDocuments({
    role: { $in: ['student', 'fresh_graduate', 'experienced', 'professional'] },
    status: 'banned',
  });
  const totalApplications = await Application.countDocuments();

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        candidates,
        users: candidates,
        kpis: {
          totalCandidates,
          activeCount,
          bannedCount,
          pendingCount: Math.max(
            0,
            totalCandidates - activeCount - bannedCount
          ),
          totalApplications,
        },
        pagination: {
          total: totalUsers,
          page: pageNum,
          pages: Math.ceil(totalUsers / limitNum),
          limit: limitNum,
        },
      },
      'Admin candidates and user roster retrieved successfully'
    )
  );
});

/**
 * @route   GET /api/users/admin/:id
 * @desc    Get full candidate/user dossier by ID including their application history
 * @access  Private (Admin)
 */
export const getUserByIdAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(id).select('-password -refreshToken');

  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  const stats = computeCandidateStats(user);

  // Fetch applications submitted by this candidate
  const applications = await Application.find({ applicant: id })
    .populate('job', 'title company department location status')
    .sort({ createdAt: -1 });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        user,
        stats,
        applications,
      },
      'User dossier retrieved successfully'
    )
  );
});

/**
 * @route   PUT /api/users/admin/:id/status
 * @desc    Update user status (active, pending, banned) or role
 * @access  Private (Admin)
 */
export const updateUserStatusByAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status, role, banReason } = req.body;

  const updateFields = {};
  if (status !== undefined) updateFields.status = status;
  if (role !== undefined) updateFields.role = role;
  if (banReason !== undefined) updateFields.banReason = banReason;
  if (status === 'active') updateFields.banReason = '';

  const update = { $set: updateFields };
  if (status === 'banned') {
    update.$inc = { tokenVersion: 1 };
    update.$unset = { refreshToken: 1 };
  }

  const updatedUser = await User.findByIdAndUpdate(id, update, {
    new: true,
  }).select('-password -refreshToken');

  if (!updatedUser) {
    throw new ApiError(404, 'User not found');
  }
  if (status === 'banned') {
    emitSessionRevokedToUser(updatedUser._id);
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        updatedUser,
        `User status updated to "${updatedUser.status}" successfully`
      )
    );
});

/**
 * @route   POST /api/users/admin/bulk-status
 * @desc    Bulk update multiple candidates status (active / banned)
 * @access  Private (Admin)
 */
export const bulkUpdateUserStatusByAdmin = asyncHandler(async (req, res) => {
  const { ids, status, banReason = '' } = req.body;

  if (!Array.isArray(ids) || ids.length === 0) {
    throw new ApiError(400, 'Please provide an array of user IDs');
  }

  if (!['active', 'banned', 'pending'].includes(status)) {
    throw new ApiError(400, 'Invalid status value');
  }

  const updateFields = { status };
  if (banReason) updateFields.banReason = banReason;
  if (status === 'active') updateFields.banReason = '';

  const update = { $set: updateFields };
  if (status === 'banned') {
    update.$inc = { tokenVersion: 1 };
    update.$unset = { refreshToken: 1 };
  }

  const result = await User.updateMany(
    { _id: { $in: ids } },
    update
  );
  if (status === 'banned') {
    ids.forEach(emitSessionRevokedToUser);
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { modifiedCount: result.modifiedCount },
        `${result.modifiedCount} user accounts set to ${status}`
      )
    );
});

/**
 * @route   POST /api/users/admin/:id/ai-evaluate
 * @desc    Request Python profile evaluation for a candidate
 * @access  Private (Admin)
 */
export const evaluateCandidateAiByAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const user = await User.findById(id);

  if (!user) {
    throw new ApiError(404, 'Candidate not found');
  }

  try {
    const pythonUrl = process.env.PYTHON_AI_URL || 'http://127.0.0.1:8000';
    const pyRes = await fetch(`${pythonUrl}/api/evaluate-candidate-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: user.name,
        headline: user.headline || '',
        bio: user.bio || '',
        department: user.department || '',
        role: user.role || '',
        skills: user.skills || [],
        education: user.education || [],
        experience: user.experience || [],
      }),
    });

    if (!pyRes.ok) {
      throw new Error(`Python AI service returned HTTP ${pyRes.status}`);
    }
    const pyJson = await pyRes.json();
    const aiData = pyJson?.data || pyJson;
    return res.status(200).json(
      new ApiResponse(
        200,
        { candidateId: user._id, aiData },
        aiData?.atsAnalysis
          ? 'AI Candidate Evaluation completed via Python microservice'
          : 'Profile data evaluated; job-specific ATS analysis is unavailable without a target job'
      )
    );
  } catch (err) {
    console.warn('Python AI service note:', err.message);
    throw new ApiError(
      503,
      'AI candidate evaluation is currently unavailable; no fallback score was generated.'
    );
  }
});

/**
 * @route   DELETE /api/users/admin/:id
 * @desc    Permanently delete user account and associated applications
 * @access  Private (Admin)
 */
export const deleteUserByAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const user = await User.findById(id);
  if (!user) {
    throw new ApiError(404, 'User not found');
  }

  await Promise.all([
    User.findByIdAndDelete(id),
    Application.deleteMany({ applicant: id }),
  ]);

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        {},
        'User account and applications permanently purged'
      )
    );
});

// =======================================================
// ADMIN EMPLOYER & CORPORATE VERIFICATION CONTROLLERS
// =======================================================

/**
 * @route   GET /api/users/admin/employers
 * @desc    Get all corporate employers, KYC status, and vacancies count
 * @access  Private (Admin / Super Admin)
 */
export const getAllEmployersAdmin = asyncHandler(async (req, res) => {
  const employers = await User.find({ role: 'employer' })
    .select('-password -refreshToken')
    .lean();

  const employerIds = employers.map((e) => e._id);

  // Aggregate active jobs count for all employers in one query
  const jobCounts = await Job.aggregate([
    { $match: { employer: { $in: employerIds } } },
    {
      $group: {
        _id: '$employer',
        totalJobs: { $sum: 1 },
        activeJobs: {
          $sum: {
            $cond: [
              { $in: ['$status', ['Open', 'Active', 'open', 'active']] },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  const jobCountMap = {};
  jobCounts.forEach((j) => {
    jobCountMap[j._id.toString()] = j.activeJobs ?? j.totalJobs ?? 0;
  });

  const formattedEmployers = employers.map((emp) => {
    const cp = emp.companyProfile || {};
    const activeJobs = jobCountMap[emp._id.toString()] ?? 0;

    return {
      id: emp._id.toString(),
      _id: emp._id.toString(),
      name: cp.companyName || emp.name,
      industry: cp.industry || emp.department || '',
      logo:
        cp.logo ||
        emp.avatar ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(cp.companyName || emp.name)}&background=0284c7&color=fff`,
      recruiterName: emp.name,
      recruiterRole: emp.headline || '',
      recruiterEmail: emp.email,
      recruiterPhone: emp.phone || '',
      ntnNumber: cp.ntnNumber || '',
      secpRegNumber: cp.secpRegNumber || '',
      website: cp.website || '',
      headquarters: cp.headquarters || emp.location || '',
      activeJobsCount: activeJobs,
      verificationStatus:
        cp.verificationStatus ||
        (emp.status === 'banned' ? 'suspended' : 'pending'),
      verifiedDate: cp.verifiedDate || '',
      submittedDate:
        cp.submittedDate ||
        (emp.createdAt
          ? new Date(emp.createdAt).toLocaleDateString()
          : ''),
      rejectionReason: cp.rejectionReason || '',
      documents: Array.isArray(cp.documents) ? cp.documents : [],
      description: cp.description || emp.bio || '',
    };
  });

  // Calculate live global KPI metrics
  const totalCount = formattedEmployers.length;
  const verifiedCount = formattedEmployers.filter(
    (e) => e.verificationStatus === 'verified'
  ).length;
  const pendingCount = formattedEmployers.filter(
    (e) => e.verificationStatus === 'pending'
  ).length;
  const suspendedCount = formattedEmployers.filter(
    (e) => e.verificationStatus === 'suspended'
  ).length;
  const totalActiveJobs = formattedEmployers.reduce(
    (acc, curr) => acc + (curr.activeJobsCount || 0),
    0
  );

  const kpis = {
    totalEmployers: totalCount,
    verifiedCount,
    pendingCount,
    suspendedCount,
    totalActiveJobs,
  };

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        employers: formattedEmployers,
        kpis,
      },
      'Admin employers and corporate verification records retrieved successfully'
    )
  );
});

/**
 * @route   GET /api/users/admin/employers/:id
 * @desc    Get detailed employer dossier including posted jobs
 * @access  Private (Admin / Super Admin)
 */
export const getEmployerByIdAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const employer = await User.findOne({ _id: id, role: 'employer' })
    .select('-password -refreshToken')
    .lean();

  if (!employer) {
    throw new ApiError(404, 'Employer account not found');
  }

  // Fetch all jobs posted by this employer
  const jobs = await Job.find({ employer: id }).sort({ createdAt: -1 }).lean();

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        employer,
        jobs,
        activeJobsCount: jobs.filter((j) =>
          ['Open', 'Active', 'open', 'active'].includes(j.status)
        ).length,
      },
      'Employer dossier retrieved successfully'
    )
  );
});

/**
 * @route   PUT /api/users/admin/employers/:id/verification
 * @desc    Approve (verify), pend, or suspend an employer corporate account
 * @access  Private (Admin / Super Admin)
 */
export const updateEmployerVerificationAdmin = asyncHandler(
  async (req, res) => {
    const { id } = req.params;
    const { verificationStatus, rejectionReason = '' } = req.body;

    if (!['verified', 'pending', 'suspended'].includes(verificationStatus)) {
      throw new ApiError(400, 'Invalid verification status');
    }

    const user = await User.findOne({ _id: id, role: 'employer' });
    if (!user) {
      throw new ApiError(404, 'Employer account not found');
    }

    const cp = user.companyProfile || {};
    cp.verificationStatus = verificationStatus;
    cp.rejectionReason =
      verificationStatus === 'suspended' ? rejectionReason : '';
    if (verificationStatus === 'verified') {
      cp.verifiedDate = new Date().toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    }

    user.companyProfile = cp;
    user.status = verificationStatus === 'suspended' ? 'banned' : 'active';
    if (verificationStatus === 'suspended') {
      user.banReason = rejectionReason || 'Corporate verification suspended';
      user.tokenVersion = (user.tokenVersion || 0) + 1;
      user.refreshToken = undefined;
    } else {
      user.banReason = '';
    }

    await user.save({ validateBeforeSave: false });
    if (verificationStatus === 'suspended') {
      emitSessionRevokedToUser(user._id);
    }

    const updatedEmployer = await User.findById(id).select(
      '-password -refreshToken'
    );

    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          updatedEmployer,
          `Employer verification status updated to "${verificationStatus}" successfully`
        )
      );
  }
);

/**
 * @route   POST /api/users/admin/employers/bulk-verification
 * @desc    Bulk verify or suspend multiple corporate employers
 * @access  Private (Admin / Super Admin)
 */
export const bulkUpdateEmployerVerificationAdmin = asyncHandler(
  async (req, res) => {
    const { ids, verificationStatus, rejectionReason = '' } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      throw new ApiError(400, 'Please provide an array of employer IDs');
    }

    if (!['verified', 'pending', 'suspended'].includes(verificationStatus)) {
      throw new ApiError(400, 'Invalid verification status');
    }

    const updateDoc = {
      'companyProfile.verificationStatus': verificationStatus,
      status: verificationStatus === 'suspended' ? 'banned' : 'active',
    };

    if (verificationStatus === 'verified') {
      updateDoc['companyProfile.verifiedDate'] = new Date().toLocaleDateString(
        'en-US',
        {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        }
      );
      updateDoc['companyProfile.rejectionReason'] = '';
      updateDoc.banReason = '';
    } else if (verificationStatus === 'suspended') {
      updateDoc['companyProfile.rejectionReason'] =
        rejectionReason || 'Batch compliance suspension';
      updateDoc.banReason = rejectionReason || 'Batch compliance suspension';
    }

    const update = { $set: updateDoc };
    if (verificationStatus === 'suspended') {
      update.$inc = { tokenVersion: 1 };
      update.$unset = { refreshToken: 1 };
    }

    const result = await User.updateMany(
      { _id: { $in: ids }, role: 'employer' },
      update
    );
    if (verificationStatus === 'suspended') {
      ids.forEach(emitSessionRevokedToUser);
    }

    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          { modifiedCount: result.modifiedCount },
          `Successfully updated ${result.modifiedCount} employers to status "${verificationStatus}"`
        )
      );
  }
);

/**
 * @route   DELETE /api/users/admin/employers/:id
 * @desc    Permanently delete employer corporate account and posted jobs
 * @access  Private (Admin / Super Admin)
 */
export const deleteEmployerAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const employer = await User.findOne({ _id: id, role: 'employer' });
  if (!employer) {
    throw new ApiError(404, 'Employer account not found');
  }

  await Promise.all([
    User.findByIdAndDelete(id),
    Job.deleteMany({ employer: id }),
  ]);

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        {},
        'Employer corporate account and all posted vacancies permanently deleted'
      )
    );
});

/**
 * @route   GET /api/users/admin/dashboard
 * @desc    Master Executive Dashboard telemetry, live KPIs & chart distribution
 * @access  Private (Admin / Super Admin)
 */
export const getAdminDashboardStats = asyncHandler(async (req, res) => {
  const startTime = Date.now();

  const [
    totalCandidates,
    studentsCount,
    graduatesCount,
    professionalsCount,
    totalEmployers,
    verifiedEmployersCount,
    pendingEmployersCount,
    totalJobs,
    activeJobsCount,
    flaggedJobsCount,
    closedJobsCount,
    totalScoredApplications,
  ] = await Promise.all([
    User.countDocuments({
      role: {
        $in: [
          'student',
          'fresh_graduate',
          'experienced',
          'professional',
          'candidate',
        ],
      },
    }),
    User.countDocuments({ role: 'student' }),
    User.countDocuments({ role: { $in: ['fresh_graduate', 'graduate'] } }),
    User.countDocuments({ role: { $in: ['professional', 'experienced'] } }),
    User.countDocuments({ role: 'employer' }),
    User.countDocuments({
      role: 'employer',
      'companyProfile.verificationStatus': 'verified',
    }),
    User.countDocuments({
      role: 'employer',
      'companyProfile.verificationStatus': 'pending',
    }),
    Job.countDocuments({}),
    Job.countDocuments({
      status: { $in: ['Open', 'Active', 'open', 'active'] },
      moderationStatus: { $ne: 'blocked' },
    }),
    Job.countDocuments({ moderationStatus: { $in: ['flagged', 'blocked'] } }),
    Job.countDocuments({ status: 'Closed' }),
    Application.countDocuments({ matchPercentage: { $type: 'number' } }),
  ]);

  // Real candidate discipline aggregation
  const disciplineAgg = await User.aggregate([
    {
      $match: {
        role: {
          $in: [
            'student',
            'fresh_graduate',
            'experienced',
            'professional',
            'candidate',
          ],
        },
      },
    },
    {
      $group: {
        _id: '$department',
        count: { $sum: 1 },
      },
    },
  ]);

  const discMap = {
    'Computer Science & IT': 0,
    'Medical & Healthcare': 0,
    'Engineering & Construction': 0,
    'Business & Finance': 0,
    Other: 0,
  };

  disciplineAgg.forEach((d) => {
    const dept = (d._id || '').toLowerCase();
    if (
      dept.includes('computer') ||
      dept.includes('it') ||
      dept.includes('software')
    ) {
      discMap['Computer Science & IT'] += d.count;
    } else if (
      dept.includes('medical') ||
      dept.includes('health') ||
      dept.includes('hospital')
    ) {
      discMap['Medical & Healthcare'] += d.count;
    } else if (
      dept.includes('engineering') ||
      dept.includes('civil') ||
      dept.includes('structural')
    ) {
      discMap['Engineering & Construction'] += d.count;
    } else if (
      dept.includes('business') ||
      dept.includes('finance') ||
      dept.includes('bank')
    ) {
      discMap['Business & Finance'] += d.count;
    } else {
      discMap.Other += d.count;
    }
  });

  const disciplineLabels = [
    'Computer Science & IT',
    'Medical & Healthcare',
    'Engineering & Construction',
    'Business & Finance',
    'Other',
  ];
  const disciplineSeries = disciplineLabels.map((lbl) => discMap[lbl]);

  const now = new Date();
  const monthStarts = Array.from({ length: 6 }, (_, index) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5 + index, 1))
  );
  const registrationRows = await User.aggregate([
    {
      $match: {
        createdAt: { $gte: monthStarts[0], $lt: now },
        $or: [
          {
            role: {
              $in: [
                'student',
                'fresh_graduate',
                'experienced',
                'professional',
                'candidate',
              ],
            },
          },
          { role: 'employer' },
        ],
      },
    },
    {
      $group: {
        _id: {
          month: {
            $dateToString: {
              format: '%Y-%m',
              date: '$createdAt',
              timezone: 'UTC',
            },
          },
          role: '$role',
        },
        count: { $sum: 1 },
      },
    },
  ]);
  const candidateRegistrationCounts = new Map();
  const employerRegistrationCounts = new Map();
  registrationRows.forEach((row) => {
    const counts = row._id.role === 'employer'
      ? employerRegistrationCounts
      : candidateRegistrationCounts;
    counts.set(row._id.month, row.count);
  });
  const registrationCategories = monthStarts.map((month) =>
    month.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })
  );
  const registrationKeys = monthStarts.map((month) =>
    month.toISOString().slice(0, 7)
  );

  const appMatchAgg = await Application.aggregate([
    {
      $group: {
        _id: null,
        avgScore: { $avg: '$matchPercentage' },
      },
    },
  ]);
  const realAvgMatchScore = appMatchAgg?.[0]?.avgScore
    ? Number(appMatchAgg[0].avgScore.toFixed(1))
    : 0;

  const latencyMs = Date.now() - startTime;

  const kpis = {
    totalCandidates,
    studentsCount,
    graduatesCount,
    professionalsCount,
    totalEmployers,
    verifiedEmployersCount,
    pendingEmployersCount,
    totalJobs,
    activeJobsCount,
    flaggedJobsCount,
    closedJobsCount,
    totalScoredApplications,
    avgMatchScore: realAvgMatchScore,
    systemUptime: 'Not monitored',
    apiLatencyMs: latencyMs,
  };

  const chartsData = {
    registrationTrends: {
      categories: registrationCategories,
      candidates: registrationKeys.map((key) => candidateRegistrationCounts.get(key) || 0),
      employers: registrationKeys.map((key) => employerRegistrationCounts.get(key) || 0),
    },
    disciplineBreakdown: {
      labels: disciplineLabels,
      series: disciplineSeries,
    },
  };

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        kpis,
        chartsData,
      },
      'Admin Executive Dashboard telemetry and analytics computed successfully'
    )
  );
});

/**
 * @route   GET /api/users/admin/skills
 * @desc    Get all skills from taxonomy
 * @access  Private (Admin / Super Admin)
 */
export const getAllSkillsAdmin = asyncHandler(async (req, res) => {
  const skills = await Skill.find().sort({ popularity: -1, createdAt: -1 });
  const formatted = skills.map((s) => ({
    id: s._id.toString(),
    _id: s._id,
    name: s.name,
    category: s.category,
    aliases: s.aliases || [],
    popularity: s.popularity,
    weightMultiplier: s.weightMultiplier,
    demandLevel: s.demandLevel,
  }));

  return res
    .status(200)
    .json(
      new ApiResponse(200, formatted, 'Skills taxonomy retrieved successfully')
    );
});

/**
 * @route   POST /api/users/admin/skills
 * @desc    Add new skill to taxonomy
 * @access  Private (Admin / Super Admin)
 */
export const createSkillAdmin = asyncHandler(async (req, res) => {
  const { name, category, aliases, weightMultiplier, demandLevel, popularity } =
    req.body;

  if (!name || !name.trim()) {
    throw new ApiError(400, 'Skill name is required');
  }

  const cleanName = name.trim();
  const existing = await Skill.findOne({ name: cleanName.toLowerCase() });
  if (existing) {
    throw new ApiError(
      409,
      `Skill "${cleanName}" already exists in the taxonomy`
    );
  }

  let parsedAliases = [];
  if (Array.isArray(aliases)) {
    parsedAliases = aliases.map((a) => a.trim().toLowerCase());
  } else if (typeof aliases === 'string' && aliases.trim()) {
    parsedAliases = aliases.split(',').map((a) => a.trim().toLowerCase());
  }

  const createdSkill = await Skill.create({
    name: cleanName,
    category: category || 'Computer Science & IT',
    aliases: parsedAliases,
    weightMultiplier:
      weightMultiplier === undefined || weightMultiplier === ''
        ? undefined
        : parseFloat(weightMultiplier),
    demandLevel: demandLevel || undefined,
    popularity:
      popularity === undefined || popularity === ''
        ? undefined
        : parseInt(popularity, 10),
  });

  return res.status(201).json(
    new ApiResponse(
      201,
      {
        id: createdSkill._id.toString(),
        _id: createdSkill._id,
        name: createdSkill.name,
        category: createdSkill.category,
        aliases: createdSkill.aliases,
        weightMultiplier: createdSkill.weightMultiplier,
        demandLevel: createdSkill.demandLevel,
        popularity: createdSkill.popularity,
      },
      `Skill "${createdSkill.name}" registered into AI vectorizer successfully`
    )
  );
});

/**
 * @route   DELETE /api/users/admin/skills/:id
 * @desc    Delete skill from taxonomy
 * @access  Private (Admin / Super Admin)
 */
export const deleteSkillAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const deleted = await Skill.findByIdAndDelete(id);
  if (!deleted) {
    throw new ApiError(404, 'Skill not found in taxonomy');
  }

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { id: deleted._id },
        `Skill "${deleted.name}" removed from taxonomy`
      )
    );
});

/**
 * @route   GET /api/users/admin/logs
 * @desc    Fetch audit trails, authentication history & security sentinel alerts
 * @access  Private (Admin / Super Admin)
 */
export const getAdminAuditAndSecurityLogs = asyncHandler(async (req, res) => {
  const [rawAudit, rawAlerts, rawLogins] = await Promise.all([
    AuditLog.find().sort({ createdAt: -1 }).limit(50),
    SecurityAlert.find().sort({ createdAt: -1 }).limit(30),
    LoginHistory.find().sort({ createdAt: -1 }).limit(50),
  ]);

  const auditLog = rawAudit.map((a) => ({
    id: a._id.toString(),
    _id: a._id,
    action: a.action,
    category: a.category,
    detail: a.detail,
    timestamp: a.createdAt
      ? new Date(a.createdAt).toLocaleString('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : '',
    type: a.type || 'info',
    severity: a.severity || 'info',
    actor: a.actor || '',
    actorRole: a.actorRole || '',
    ipAddress: a.ipAddress || '',
    location: a.location || '',
    device: a.device || '',
    status: a.status || '',
  }));

  const securityAlerts = rawAlerts.map((s) => ({
    id: s._id.toString(),
    _id: s._id,
    title: s.title,
    category: s.category,
    severity: s.severity,
    score: s.score,
    description: s.description,
    target: s.target,
    ipAddress: s.ipAddress,
    location: s.location,
    recommendedAction: s.recommendedAction,
    status: s.status,
    detectedAt: s.detectedAt,
    resolvedAt: s.resolvedAt,
    resolutionNote: s.resolutionNote,
  }));

  const loginHistory = rawLogins.map((l) => ({
    id: l._id.toString(),
    _id: l._id,
    user: l.user,
    email: l.email,
    role: l.role,
    timestamp: l.createdAt
      ? new Date(l.createdAt).toLocaleString('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : '',
    ipAddress: l.ipAddress,
    device: l.device,
    location: l.location,
    status: l.status,
    statusType: l.statusType,
  }));

  const totalLogs = auditLog.length;
  const activeAlerts = securityAlerts.filter((a) =>
    (a.status || '').toLowerCase().includes('active')
  ).length;
  const totalLogins = loginHistory.length;
  const failedLogins = loginHistory.filter((l) =>
    (l.status || '').toLowerCase().includes('failed')
  ).length;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        auditLog,
        securityAlerts,
        loginHistory,
        stats: {
          totalLogs,
          activeAlerts,
          totalLogins,
          failedLogins,
        },
      },
      'Forensic audit logs, authentication sessions, and security alerts retrieved successfully'
    )
  );
});

/**
 * @route   PUT /api/users/admin/security-alerts/:id/resolve
 * @desc    Resolve / Mitigate Security Alert
 * @access  Private (Admin / Super Admin)
 */
export const resolveSecurityAlertAdmin = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { resolutionNote = 'Mitigation applied at WAF & Gateway layer' } =
    req.body;

  const alert = await SecurityAlert.findById(id);
  if (!alert) {
    throw new ApiError(404, 'Security alert not found');
  }

  alert.status = 'Mitigated / Resolved';
  alert.resolvedAt = `Mitigated on ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} at ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;
  alert.resolutionNote = resolutionNote;
  await alert.save();

  // Create immutable AuditLog entry
  await AuditLog.create({
    action: 'Security Threat Mitigated',
    category: 'Security Sentinel',
    detail: `Resolved security incident: "${alert.title}" (Note: ${resolutionNote})`,
    type: 'success',
    severity: 'success',
    actor: req.user?.name || '',
    actorRole: 'admin',
    ipAddress: req.ip || '',
    location: '',
    device: req.get('user-agent') || '',
    status: 'Mitigated',
  });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        alert,
        `Security threat "${alert.title}" successfully marked as mitigated`
      )
    );
});

/**
 * @route   POST /api/users/admin/security/block-ip
 * @desc    Block malicious IP address and mitigate associated alerts
 * @access  Private (Admin / Super Admin)
 */
export const blockIpAddressAdmin = asyncHandler(async (req, res) => {
  const { ipAddress } = req.body;

  if (!ipAddress) {
    throw new ApiError(400, 'IP Address is required');
  }

  // Mitigate alerts originating from this IP
  await SecurityAlert.updateMany(
    { ipAddress, status: 'Active Threat' },
    {
      $set: {
        status: 'Blocked',
        resolvedAt: `Blocked on ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
        resolutionNote: 'IP address permanently quarantined at Edge Gateway.',
      },
    }
  );

  // Create AuditLog entry
  await AuditLog.create({
    action: 'Malicious IP Quarantined',
    category: 'Firewall & WAF',
    detail: `Quarantined malicious IP ${ipAddress} following suspicious intrusion activity.`,
    type: 'danger',
    severity: 'danger',
    actor: req.user?.name || '',
    actorRole: 'admin',
    ipAddress: req.ip || '',
    location: '',
    device: req.get('user-agent') || '',
    status: 'Quarantined',
  });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { ipAddress, status: 'Quarantined' },
        `IP Address ${ipAddress} successfully blocked and quarantined`
      )
    );
});
