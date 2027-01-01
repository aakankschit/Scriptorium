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

export const CopyIcon = () => (
  <Icon width="13" height="13">
    <rect x="5.5" y="5.5" width="8.5" height="9" rx="1.5" />
    <path d="M3 10.5H2.5A1 1 0 0 1 1.5 9.5v-7a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1V3" />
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

export const SlidersIcon = () => (
  <Icon>
    <path d="M2 4.5h3m3 0h6M2 11.5h6m3 0h3" />
    <circle cx="6.5" cy="4.5" r="1.5" />
    <circle cx="9.5" cy="11.5" r="1.5" />
  </Icon>
)

export const GearIcon = () => (
  <Icon>
    <circle cx="8" cy="8" r="2.1" />
    <path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2" />
  </Icon>
)

export const CodeIcon = () => (
  <Icon>
    <path d="m4.8 4.8-3.4 3.2 3.4 3.2m6.4-6.4 3.4 3.2-3.4 3.2M9.4 2 6.6 14" />
  </Icon>
)

export const PenIcon = () => (
  <Icon>
    <path d="m2 14 .8-3.7L11 2.1a1.6 1.6 0 0 1 2.3 0l.6.6a1.6 1.6 0 0 1 0 2.3l-8.2 8.2zM9.6 3.5l2.9 2.9" />
  </Icon>
)

export const DocumentIcon = () => (
  <Icon>
    <path d="M8.8 1.5h-5c-.6 0-1 .4-1 1v11c0 .6.4 1 1 1h8.4c.6 0 1-.4 1-1V6L8.8 1.5Zm0 .2V6H13M5.6 9h4.8m-4.8 2.5h3.2" />
  </Icon>
)

export const ReviewIcon = () => (
  <Icon>
    <circle cx="6.8" cy="6.8" r="5" />
    <path d="m10.5 10.5 3.8 3.8M4.7 6.8l1.4 1.4 2.8-3" />
  </Icon>
)

export const NewChatIcon = () => (
  <Icon>
    <path d="M8 2H3.5A1.5 1.5 0 0 0 2 3.5v9A1.5 1.5 0 0 0 3.5 14h9a1.5 1.5 0 0 0 1.5-1.5V8M7 9l.5-2.3 5-5a1.3 1.3 0 1 1 1.8 1.8l-5 5z" />
  </Icon>
)

export const SendIcon = () => (
  <Icon strokeWidth="1.8">
    <path d="M8 13.5V2.8m-4.7 4.6L8 2.7l4.7 4.7" />
  </Icon>
)

export const CheckIcon = () => <Icon strokeWidth="1.8"><path d="m2.5 8 3.7 3.8 7.5-7.6" /></Icon>
export const InsertPromptIcon = () => <Icon><path d="M3.5 12.5 12 4m-7 0h7v7" /></Icon>
export const DownIcon = () => <Icon width="12" height="12" strokeWidth="1.8"><path d="m3.5 6 4.5 4.5L12.5 6" /></Icon>
