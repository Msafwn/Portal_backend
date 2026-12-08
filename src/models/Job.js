import mongoose from 'mongoose';

const requiredSkillSchema = new mongoose.Schema(
  {
    skill: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Skill',
    },
    name: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    weight: {
      type: Number,
      default: 1,
      min: 1,
      max: 5,
    },
    mandatory: {
      type: Boolean,
      default: false,
    },
  },
  { _id: false }
);

const jobSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Job title is required'],
      trim: true,
    },
    company: {
      type: String,
      required: [true, 'Company name is required'],
      trim: true,
    },
    employer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    description: {
      type: String,
      required: [true, 'Job description is required'],
    },
    jobType: {
      type: String,
      enum: [
        'internship',
        'scholarship',
        'entry_level',
        'trainee',
        'mid_level',
        'senior_level',
        'experienced',
        'part_time',
        'full_time',
        'Internship',
        'Scholarship',
        'Entry-Level',
        'Mid-Level',
        'Senior-Level',
        'Full-Time',
        'Part-Time',
        'Contract',
      ],
    },
    department: {
      type: String,
      trim: true,
    },
    category: {
      type: String,
      trim: true,
    },
    requiredSkills: {
      type: [requiredSkillSchema],
      validate: {
        validator: function (v) {
          return v && v.length > 0;
        },
        message: 'At least one required skill must be specified',
      },
    },
    experienceRequired: {
      type: Number,
      min: 0,
    },
    minExperienceYears: {
      type: Number,
      min: 0,
    },
    educationRequirement: {
      type: String,
      trim: true,
    },
    location: {
      type: String,
      required: [true, 'Job location is required'],
      trim: true,
    },
    workMode: {
      type: String,
      enum: ['On-site', 'Remote', 'Hybrid'],
    },
    salaryRange: {
      min: { type: Number },
      max: { type: Number },
      currency: { type: String, default: 'PKR' },
      isNegotiable: { type: Boolean, default: false },
    },
    deadline: {
      type: Date,
    },
    status: {
      type: String,
      enum: ['Open', 'Closed', 'Draft', 'Active', 'Paused'],
      default: 'Open',
    },
    moderationStatus: {
      type: String,
      enum: ['approved', 'pending', 'flagged', 'blocked'],
      default: 'approved',
    },
    flagReason: {
      type: String,
      trim: true,
      default: '',
    },
    discipline: {
      type: String,
      trim: true,
    },
    targetRole: {
      type: String,
      trim: true,
      default: '',
    },
    experienceLevel: {
      type: String,
      trim: true,
    },
    totalSeats: {
      type: Number,
      min: 1,
    },
    filledSeats: {
      type: Number,
      default: 0,
      min: 0,
    },
    applicantsCount: {
      type: Number,
      default: 0,
    },
    overview: {
      type: String,
      trim: true,
    },
    requirements: {
      type: [String],
      default: [],
    },
    qualifications: {
      type: String,
      trim: true,
    },
    perks: {
      type: [String],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

jobSchema.index({ employer: 1, createdAt: -1 });
jobSchema.index({ status: 1, createdAt: -1 });
jobSchema.index({ status: 1, jobType: 1 });
jobSchema.index({ status: 1, workMode: 1 });
jobSchema.index({ status: 1, category: 1 });
jobSchema.index({ 'requiredSkills.name': 1 });
jobSchema.index({ deadline: 1 });
jobSchema.index(
  { title: 'text', description: 'text', company: 'text', category: 'text' },
  {
    weights: { title: 10, company: 5, category: 3, description: 1 },
    name: 'job_search_index',
  }
);

const Job = mongoose.model('Job', jobSchema);

export default Job;
