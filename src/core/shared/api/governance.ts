export type GovernanceRoles = 'members' | 'owners';
export interface WorkspaceGovernance {
  containerCreation: GovernanceRoles;
  guestInvitations: GovernanceRoles;
  publicPublishing: GovernanceRoles;
  readableExport: GovernanceRoles;
  aiUse: GovernanceRoles;
}
export interface SpaceGovernance {
  classification: 'standard' | 'confidential';
  publicLinksException: boolean;
  aiException: boolean;
}
