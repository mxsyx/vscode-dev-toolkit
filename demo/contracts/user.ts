export interface UserEndpoints {
  "user/v1/login": {
    POST: {
      payload: {
        phoneNumber?: string;
        loginType: LoginType;
        verifyCode?: string;
        password?: string;
        ticket?: string;
        /** 邀请码 */
        inviteCode?: string;
      };
      params: {};
      data: Profile;
    };
  };
}
