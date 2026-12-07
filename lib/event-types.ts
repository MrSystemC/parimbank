export type UserRole = 'owner' | 'admin' | 'moderator' | 'user';
export type EventStatus = 'active' | 'completed' | 'scheduled' | 'paused' | 'cancelled';
export type AppEvent = {
  id:string; title:string; subtitle:string; region:string; city:string; category:string; imageKey:string;
  totalTickets:number; soldTickets:number; ticketPrice:number; status:EventStatus; startsAt:string;
  winnerTicket:number|null; winnerName:string|null; winnerUserId:string|null; drawnAt:string|null;
  myTickets:number[]; archived:boolean; prizeType:string; prizeName:string; imageId:string|null; imageUrl:string|null;
};
export type CoinRequest = { id:string; userId:string; userName:string; amount:number; message:string; status:'pending'|'approved'|'rejected'; createdAt:string };
export type ProjectSettings = { participationEnabled:boolean; coinRequestsEnabled:boolean; supportEnabled:boolean; announcement:string; supportResponseHours:number };
export type SiteContent = {
  brandName:string; brandTagline:string; pageTitle:string; metaDescription:string;
  heroEyebrow:string; heroTitle:string; heroDescription:string; heroPrimaryCta:string; heroSecondaryCta:string;
  eventsHeading:string; eventsDescription:string; ticketsEyebrow:string; ticketsTitle:string; ticketsDescription:string;
  ticketsEmptyTitle:string; ticketsEmptyText:string; resultsTitle:string; resultsDescription:string; footerText:string;
  navEventsLabel:string; navTicketsLabel:string; navResultsLabel:string; navBalanceLabel:string; navHowLabel:string; navSupportLabel:string; navTelegramLabel:string;
  balanceTitle:string; balanceDescription:string; profileTitle:string; profileDescription:string; howTitle:string; howDescription:string; supportTitle:string; supportDescription:string;
  accentColor:string; backgroundColor:string; surfaceColor:string;
  logoAssetKey:string|null; heroAssetKey:string|null; faviconAssetKey:string|null;
};
export type EventAutomationTemplate = {
  title:string; subtitle:string; category:string; prizeType:string; prizeName:string;
  totalTickets:number; ticketPrice:number; imageId:string|null;
};
export type EventAutomationRun = {id:string;scheduledFor:string;status:'queued'|'running'|'completed'|'partial'|'failed';totalJobs:number;createdJobs:number;failedJobs:number;cancelledJobs:number;createdAt:string;completedAt:string|null;cancelledAt:string|null};
export type EventAutomationConfig = {
  enabled:boolean; mode:'interval'|'once'; intervalDays:number; scheduledAt:string|null; nextRunAt:number|null;
  regions:string[]; template:EventAutomationTemplate;
};
export type SupportMessage = { id:string; senderId:string; senderName:string; isAdmin:boolean; internal:boolean; body:string; createdAt:string };
export type SupportThread = {
  id:string; userId:string; userName:string; subject:string; eventId:string|null; eventTitle:string|null;
  status:'open'|'in_progress'|'resolved'; priority:'normal'|'high'; unreadCount:number; createdAt:string; updatedAt:string; messages:SupportMessage[]; hasEarlierMessages:boolean; historyCursor:string|null;
};
export type AdminUser = {id:string;name:string;balance:number;role:UserRole;status:'active'|'blocked';createdAt:string;ticketCount:number;eventCount:number;username?:string|null;email?:string|null;telegramId?:string|null;hasPassword?:boolean;activeSessions?:number;telegramLinked?:boolean};
export type AppState = {
  user:{id:string;name:string;balance:number;isAdmin:boolean;isOwner:boolean;role:UserRole;status:'active'|'blocked'};
  events:AppEvent[]; categories:string[]; requests:CoinRequest[];
  notifications:{id:string;title:string;message:string;read:boolean;createdAt:string}[];
  transactions:{id:string;label:string;amount:number;createdAt:string}[];
  adminUsers:AdminUser[];
  contactMessages:{id:string;userId:string;userName:string;eventId:string|null;eventTitle:string|null;message:string;createdAt:string}[];
  supportThreads:SupportThread[]; settings:ProjectSettings; siteContent:SiteContent; eventAutomation:EventAutomationConfig; automationRuns:EventAutomationRun[];
  adminTransactions:{id:string;userId:string;userName:string;label:string;amount:number;createdAt:string}[];
  auditLog:{id:string;actorId:string;actorName:string;action:string;targetId:string;details:string;createdAt:string}[];
  adminParticipants:{eventId:string;userId:string;userName:string;ticketNumbers:number[]}[];
  adminStats:{users:number;activeEvents:number;totalTickets:number;pendingRequests:number;openThreads:number;coinsInCirculation:number}|null;
  limits:{users:number;threads:number;messagesPerThread:number;transactions:number;audit:number;participants:number};
};
export type EventFields = {title:string;subtitle:string;region:string;city:string;category:string;imageKey?:string;prizeType:string;prizeName:string;imageId?:string|null;totalTickets:number;ticketPrice:number;startsAt:string};
export type EventAction =
  | {kind:'buy';eventId:string;quantity:number;requestId:string}
  | {kind:'requestCoins';amount:number;message:string}
  | {kind:'reviewRequest';id:string;approved:boolean}
  | {kind:'createCategory';name:string}
  | {kind:'updateCategory';name:string;newName:string}
  | {kind:'deleteCategory';name:string;replacement?:string}
  | {kind:'updateSiteContent';content:SiteContent}
  | {kind:'updateEventAutomation';config:EventAutomationConfig}
  | {kind:'cancelAutomatedEvents';scope:'all'|'selected';eventIds?:string[]}
  | ({kind:'createEvent'} & EventFields)
  | ({kind:'updateEvent';eventId:string} & EventFields)
  | {kind:'setEventStatus';eventId:string;status:'active'|'paused'|'cancelled';reason:string}
  | {kind:'readNotifications'}
  | {kind:'contact';eventId?:string;message:string}
  | {kind:'createThread';subject:string;message:string;eventId?:string}
  | {kind:'replyThread';threadId:string;message:string;internal?:boolean}
  | {kind:'readThread';threadId:string;readThrough?:string}
  | {kind:'updateThread';threadId:string;status?:'open'|'in_progress'|'resolved';priority?:'normal'|'high'}
  | {kind:'updateUser';userId:string;role?:'admin'|'moderator'|'user';status?:'active'|'blocked';reason:string}
  | {kind:'adjustBalance';userId:string;amount:number;reason:string;requestId:string}
  | {kind:'updateSettings';settings:ProjectSettings};
