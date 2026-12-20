import type { ReactNode, SVGProps } from 'react'

function Icon({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  )
}

export const BranchIcon = () => (
  <Icon>
    <circle cx="4" cy="3" r="1.7" />
    <circle cx="4" cy="13" r="1.7" />
    <circle cx="12" cy="4" r="1.7" />
    <path d="M4 4.7v6.6M12 5.7C12 10 4 7 4 11" />
  </Icon>
)

export const SidebarIcon = () => (
  <Icon>
    <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2" />
    <path d="M5.7 2.7v10.6" />
  </Icon>
)

export const DockIcon = () => (
  <Icon>
    <rect x="1.7" y="2.7" width="12.6" height="10.6" rx="2" />
    <path d="M9.3 2.7v10.6" />
  </Icon>
)

/** The assistant: a four-pointed spark. */
export const AssistantIcon = () => (
  <Icon>
    <path d="M8 2.2c.5 3.1 1.9 4.6 5.3 5.3-3.4.7-4.8 2.2-5.3 5.3-.5-3.1-1.9-4.6-5.3-5.3 3.4-.7 4.8-2.2 5.3-5.3z" />
  </Icon>
)

export const CommentIcon = () => (
  <Icon>
    <path d="M2.7 4.2a1.5 1.5 0 0 1 1.5-1.5h7.6a1.5 1.5 0 0 1 1.5 1.5v5.1a1.5 1.5 0 0 1-1.5 1.5H7.4l-3 2.4v-2.4h-.2a1.5 1.5 0 0 1-1.5-1.5z" />
  </Icon>
)

export const FoldCommentsIcon = () => (
  <Icon>
    <path d="M2.5 2.5v11M12 3.5L7.5 8l4.5 4.5" />
  </Icon>
)

export const FilterIcon = () => (
  <Icon>
    <path d="M2 3h12l-4.7 5.5v3.8l-2.6 1V8.5z" />
  </Icon>
)

export const CloseIcon = () => (
  <Icon width="12" height="12">
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
)

export const RefreshIcon = () => (
  <Icon>
    <path d="M13 8a5 5 0 1 1-1.5-3.6" />
    <path d="M13 2.6v2.9h-2.9" />
  </Icon>
)

export const LinkIcon = () => (
  <Icon>
    <path d="M6.7 9.3a2.6 2.6 0 0 0 3.7 0l2-2a2.6 2.6 0 0 0-3.7-3.7l-.7.7" />
    <path d="M9.3 6.7a2.6 2.6 0 0 0-3.7 0l-2 2a2.6 2.6 0 0 0 3.7 3.7l.7-.7" />
  </Icon>
)

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <Icon width="12" height="12" style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.12s' }}>
    <path d="M6 3.5l4.5 4.5L6 12.5" />
  </Icon>
)

export const GearIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.1" />
    <path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2" />
  </Icon>
)
