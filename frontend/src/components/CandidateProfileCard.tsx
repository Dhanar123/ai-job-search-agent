import React, { useState } from 'react';
import { Briefcase, Edit3, GraduationCap, RotateCcw, Sparkles, UserCheck } from 'lucide-react';
import type { CandidateProfile } from '../types';

interface CandidateProfileCardProps {
  profile: CandidateProfile | null;
  onUpdateProfile: (profile: CandidateProfile | null) => void;
}

export const CandidateProfileCard: React.FC<CandidateProfileCardProps> = ({
  profile,
  onUpdateProfile,
}) => {
  const [showAllSkills, setShowAllSkills] = useState(false);
  const [isEditingManual, setIsEditingManual] = useState(false);

  const [manualName, setManualName] = useState(profile?.name || '');
  const [manualExp, setManualExp] = useState<number>(profile?.total_experience_years || 1);
  const [manualSkills, setManualSkills] = useState(profile?.skills.join(', ') || '');
  const [manualSummary, setManualSummary] = useState(profile?.summary || '');

  const openEditor = () => {
    setManualName(profile?.name || 'Candidate');
    setManualExp(profile?.total_experience_years ?? 1);
    setManualSkills(profile?.skills.join(', ') || '');
    setManualSummary(profile?.summary || '');
    setIsEditingManual(true);
  };

  const handleSaveManual = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedSkills = manualSkills
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const nextProfile: CandidateProfile = {
      name: manualName.trim() || 'Candidate',
      email: profile?.email || '',
      phone: profile?.phone || '',
      location: profile?.location || '',
      summary:
        manualSummary.trim() ||
        `Candidate with ${manualExp} years of experience and skills in ${parsedSkills.join(', ') || 'software engineering'}.`,
      skills: parsedSkills,
      experience: profile?.experience || [],
      total_experience_years: Math.max(0, manualExp),
      education: profile?.education || [],
      projects: profile?.projects || [],
      certifications: profile?.certifications || [],
      languages: profile?.languages || [],
      preferences: profile?.preferences || {
        preferred_roles: [],
        preferred_locations: [],
        salary_expectation: '',
        experience_level: '',
      },
    };
    onUpdateProfile(nextProfile);
    setIsEditingManual(false);
  };

  const visibleSkills = profile
    ? showAllSkills
      ? profile.skills
      : profile.skills.slice(0, 12)
    : [];

  return (
    <section className="card profile-card" aria-label="Candidate Profile">
      <div className="card-header" style={{ marginBottom: 2 }}>
        <h2 className="card-eyebrow">
          <UserCheck size={15} color="var(--accent)" />
          Candidate Profile
        </h2>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={isEditingManual ? () => setIsEditingManual(false) : openEditor}
            title={isEditingManual ? 'Close editor' : 'Edit or enter profile manually'}
          >
            <Edit3 size={13} />
            {isEditingManual ? 'Cancel' : profile ? 'Edit' : 'Manual'}
          </button>
          {profile && !isEditingManual && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => onUpdateProfile(null)}
              title="Reset candidate profile"
            >
              <RotateCcw size={13} />
            </button>
          )}
        </div>
      </div>

      {isEditingManual ? (
        <form
          onSubmit={handleSaveManual}
          style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1 }}
        >
          <div className="profile-manual-grid">
            <div className="field-group">
              <label className="field-label" htmlFor="manual-name">Full Name</label>
              <input
                id="manual-name"
                className="input-control"
                value={manualName}
                onChange={(e) => setManualName(e.target.value)}
                placeholder="e.g. Aarav Kumar"
              />
            </div>

            <div className="field-group">
              <label className="field-label" htmlFor="manual-exp">Exp (Yrs)</label>
              <input
                id="manual-exp"
                type="number"
                min={0}
                max={40}
                className="input-control"
                value={manualExp}
                onChange={(e) => setManualExp(Number(e.target.value) || 0)}
              />
            </div>
          </div>

          <div className="field-group">
            <label className="field-label" htmlFor="manual-skills">Skills (comma separated)</label>
            <input
              id="manual-skills"
              className="input-control"
              value={manualSkills}
              onChange={(e) => setManualSkills(e.target.value)}
              placeholder="Python, FastAPI, React, SQL"
            />
          </div>

          <div className="field-group" style={{ flex: 1 }}>
            <label className="field-label" htmlFor="manual-summary">Professional Summary</label>
            <textarea
              id="manual-summary"
              rows={2}
              className="input-control"
              style={{ flex: 1, minHeight: 54, resize: 'vertical' }}
              value={manualSummary}
              onChange={(e) => setManualSummary(e.target.value)}
              placeholder="Brief overview of your engineering focus..."
            />
          </div>

          <button type="submit" className="btn btn-primary btn-sm" style={{ marginTop: 'auto' }}>
            Save Profile
          </button>
        </form>
      ) : profile ? (
        <>
          <div className="profile-identity">
            <div>
              <h3 className="profile-name">{profile.name || 'Candidate Profile'}</h3>
              <p className="profile-meta">
                {profile.location ? `${profile.location} • ` : ''}
                {profile.total_experience_years} yr{profile.total_experience_years === 1 ? '' : 's'} experience
              </p>
            </div>
            <span className="chip success">
              <Sparkles size={11} />
              Ready
            </span>
          </div>

          {profile.summary && <p className="profile-summary">{profile.summary}</p>}

          {profile.skills.length > 0 && (
            <div>
              <p className="profile-section-label">Extracted Skills ({profile.skills.length})</p>
              <div className="chip-wrap">
                {visibleSkills.map((skill) => (
                  <span key={skill} className="chip">
                    {skill}
                  </span>
                ))}
                {profile.skills.length > 12 && (
                  <button
                    type="button"
                    className="preset-pill"
                    onClick={() => setShowAllSkills((v) => !v)}
                  >
                    {showAllSkills ? 'Show less' : `+${profile.skills.length - 12} more`}
                  </button>
                )}
              </div>
            </div>
          )}

          {profile.education.length > 0 && (
            <div>
              <p className="profile-section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <GraduationCap size={12} />
                Education
              </p>
              <ul className="profile-edu-list">
                {profile.education.slice(0, 2).map((edu, idx) => (
                  <li key={idx}>
                    <strong>{edu.degree || 'Degree'}</strong>
                    {edu.field_of_study ? ` (${edu.field_of_study})` : ''} — {edu.institution}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {profile.experience.length > 0 && (
            <div>
              <p className="profile-section-label" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <Briefcase size={12} />
                Recent Experience
              </p>
              <ul className="profile-edu-list">
                {profile.experience.slice(0, 2).map((exp, idx) => (
                  <li key={idx}>
                    <strong>{exp.title}</strong> at {exp.company}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      ) : (
        <div className="profile-empty-box">
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', maxWidth: 245 }}>
            Upload your PDF resume above to auto-fill skills, experience, and roles—or enter your details manually.
          </p>
          <button type="button" className="btn btn-outline btn-sm" onClick={openEditor}>
            Enter Profile Manually
          </button>
        </div>
      )}
    </section>
  );
};
