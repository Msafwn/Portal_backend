const DEPARTMENT_CATEGORIES = [
  {
    key: 'it',
    pattern: /software|computer|information technology|\bit\b|data science|cyber|web|\bai\b/i,
  },
  {
    key: 'medical',
    pattern: /med|health|pharm|clinic|doctor|dent|nurs|biotech/i,
  },
  {
    key: 'engineering',
    pattern: /civil|mech|electr|construct|struct|architec|telecom|engineering/i,
  },
  {
    key: 'business',
    pattern: /bus|fin|bank|acc|market|commerc|econ|manage|audit/i,
  },
];

const ROLE_JOB_TYPES = {
  student: ['internship', 'part_time', 'scholarship'],
  fresh_graduate: ['entry_level', 'trainee', 'full_time'],
  experienced: ['mid_level', 'senior_level', 'experienced', 'contract'],
  professional: ['mid_level', 'senior_level', 'experienced', 'contract'],
};

const normalizeJobType = (jobType) =>
  String(jobType || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

const getDepartmentCategory = (department) => {
  const normalizedDepartment = String(department || '').toLowerCase().trim();
  if (!normalizedDepartment) return null;

  return (
    DEPARTMENT_CATEGORIES.find(({ pattern }) => pattern.test(normalizedDepartment))
      ?.key || null
  );
};

const departmentsMatch = (candidateDepartment, jobDepartment) => {
  const candidate = String(candidateDepartment || '').toLowerCase().trim();
  const job = String(jobDepartment || '').toLowerCase().trim();

  if (!candidate) return true;
  if (!job) return false;
  if (
    candidate === job ||
    (candidate.length >= 3 && job.includes(candidate)) ||
    (job.length >= 3 && candidate.includes(job))
  ) {
    return true;
  }

  const candidateCategory = getDepartmentCategory(candidate);
  return Boolean(candidateCategory && candidateCategory === getDepartmentCategory(job));
};

export const getCandidateRoleMatchJobs = (jobs, user) => {
  const userRole = String(user.role || '').toLowerCase().trim();
  const userDepartment = user.department || '';
  const allowedJobTypes = ROLE_JOB_TYPES[userRole];
  const departmentJobs = jobs.filter((job) =>
    departmentsMatch(userDepartment, job.department)
  );
  const roleJobs = departmentJobs.filter((job) => {
    const jobType = normalizeJobType(job.jobType);
    return !allowedJobTypes || allowedJobTypes.includes(jobType);
  });

  if (userRole === 'student' && roleJobs.length === 0) {
    return departmentJobs.filter(
      (job) => normalizeJobType(job.jobType) === 'full_time'
    );
  }

  return roleJobs;
};
