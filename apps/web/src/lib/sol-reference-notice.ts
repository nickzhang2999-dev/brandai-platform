import type { SolReferenceLookupIssue } from "@brandai/contracts";

export const referenceLookupNotice:Record<SolReferenceLookupIssue,string>={
  library_not_ready:"本次检索时，当前工作区的案例库尚未就绪。可以补充获准使用的参考，或仅用当前项目资料。",
  denied:"本次未获准读取这份参考。可以补充获准使用的参考，或仅用当前项目资料。",
  unavailable:"本次参考资料读取失败。可以稍后重试，或仅用当前项目资料。",
};
