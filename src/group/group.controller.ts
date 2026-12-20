import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Patch,
  Delete,
  Query,
  UseGuards,
  Optional,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { VisibilityGuard } from '../shared/guard/visibility.guard';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiBody,
  ApiResponse,
} from '@nestjs/swagger';
import { CreateGroupDto } from './dto/create-group.dto';
import { UpdateGroupDto } from './dto/update-group.dto';
import { GroupEntity } from './infrastructure/persistence/relational/entities/group.entity';
import { GroupService } from './group.service';
import { Public } from '../auth/decorators/public.decorator';
import { JWTAuthGuard } from '../auth/auth.guard';
import { PaginationDto } from '../utils/dto/pagination.dto';
import { PaginationResult } from '../utils/generic-pagination';
import { AuthUser } from '../core/decorators/auth-user.decorator';
import { User } from '../user/domain/user';
import { QueryGroupDto } from './dto/group-query.dto';
import { GroupEventsQueryDto } from './dto/group-events-query.dto';
import { EventEntity } from '../event/infrastructure/persistence/relational/entities/event.entity';
import { GroupMemberEntity } from '../group-member/infrastructure/persistence/relational/entities/group-member.entity';
import { UpdateGroupMemberRoleDto } from '../group-member/dto/create-groupMember.dto';
// import { MatrixMessage } from '../matrix/matrix-types';
import { Permissions } from '../shared/guard/permissions.decorator';
import { PermissionsGuard } from '../shared/guard/permissions.guard';
import { GroupPermission, UserPermission } from '../core/constants/constant';
import { GroupMailService } from '../group-mail/group-mail.service';
import {
  SendAdminMessageDto,
  PreviewAdminMessageDto,
} from './dto/admin-message.dto';
import { ContactAdminsDto } from './dto/contact-admins.dto';
import { DashboardGroupsSummaryDto } from './dto/dashboard-groups-summary.dto';
import { DashboardGroupsQueryDto } from './dto/dashboard-groups-query.dto';
import { GroupDIDFollowService } from '../group-did-follow/group-did-follow.service';
import { CreateGroupDIDFollowDto } from '../group-did-follow/dto/create-group-did-follow.dto';
import { GroupDIDFollowResponseDto } from '../group-did-follow/dto/group-did-follow-response.dto';

@ApiTags('Groups')
@Controller('groups')
@ApiBearerAuth()
@UseGuards(JWTAuthGuard)
export class GroupController {
  constructor(
    private readonly groupService: GroupService,
    private readonly groupMailService: GroupMailService,
    private readonly groupDidFollowService: GroupDIDFollowService,
  ) {}

  @Permissions({
    context: 'user',
    permissions: [UserPermission.CreateGroups],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Post()
  @ApiOperation({ summary: 'Create a new group' })
  async create(
    @Body() createGroupDto: CreateGroupDto,
    @AuthUser() user: User,
  ): Promise<GroupEntity> {
    return this.groupService.create(createGroupDto, user.id);
  }

  @Public()
  @UseGuards(VisibilityGuard)
  @Get()
  @ApiOperation({
    summary:
      'Get all groups, public endpoint with optional auth for more visibility',
  })
  async showAll(
    @Query() pagination: PaginationDto,
    @Query() query: QueryGroupDto,
    @Optional() @AuthUser() user?: User,
  ): Promise<PaginationResult<GroupEntity>> {
    return this.groupService.showAll(pagination, query, user?.id);
  }

  @Permissions({
    context: 'user',
    permissions: [UserPermission.CreateEvents, UserPermission.ViewGroups],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Get('me')
  @ApiOperation({ summary: 'Get groups where user can create events' })
  async showGroupsWhereUserCanCreateEvents(
    @AuthUser() user: User,
  ): Promise<GroupEntity[]> {
    return await this.groupService.getGroupsWhereUserCanCreateEvents(user.id);
  }

  @Get('dashboard/summary')
  @ApiOperation({
    summary: 'Get dashboard summary with counts and group previews',
    description:
      'Returns group counts and limited previews for the dashboard. Optimized for fast loading.',
  })
  async getDashboardSummary(
    @AuthUser() user: User,
  ): Promise<DashboardGroupsSummaryDto> {
    return await this.groupService.getDashboardSummary(user.id);
  }

  @Get('dashboard')
  @ApiOperation({
    summary: 'Get paginated list of user groups with optional role filter',
    description:
      'Returns paginated groups for the current user. Use role=leader for groups where user is owner/admin/moderator, role=member for regular membership.',
  })
  async showDashboardGroups(
    @AuthUser() user: User,
    @Query() pagination: PaginationDto,
    @Query() query: DashboardGroupsQueryDto,
  ) {
    return await this.groupService.showDashboardGroupsPaginated(
      user.id,
      pagination,
      query.role,
    );
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageGroup],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Get(':slug/edit')
  @ApiOperation({ summary: 'Edit a group by slug' })
  async editGroup(@Param('slug') slug: string): Promise<GroupEntity> {
    return await this.groupService.editGroup(slug);
  }

  @Public()
  @UseGuards(JWTAuthGuard, VisibilityGuard)
  @Get(':slug')
  @ApiOperation({
    summary: 'Get group by group slug and authenticated user',
  })
  async showGroup(
    @Param('slug') slug: string,
    @Optional() @AuthUser() user?: User,
  ): Promise<GroupEntity> {
    return await this.groupService.showGroup(slug, user?.id);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageGroup],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Patch(':slug')
  @ApiOperation({ summary: 'Update a group by slug' })
  async updateGroup(
    @Param('slug') slug: string,
    @Body() updateGroupDto: UpdateGroupDto,
  ): Promise<GroupEntity> {
    return this.groupService.update(slug, updateGroupDto);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.DeleteGroup],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Delete(':slug')
  @ApiOperation({ summary: 'Delete a group by slug' })
  async removeGroup(@Param('slug') slug: string): Promise<any> {
    return this.groupService.remove(slug);
  }

  @Public()
  @UseGuards(JWTAuthGuard, VisibilityGuard)
  @Get(':slug/about')
  @ApiOperation({ summary: 'Get group about' })
  async showGroupAbout(@Param('slug') slug: string): Promise<{
    events: EventEntity[];
    groupMembers: GroupMemberEntity[];
  }> {
    return await this.groupService.showGroupAbout(slug);
  }

  @Public()
  @UseGuards(JWTAuthGuard, VisibilityGuard)
  @Get(':slug/events')
  @ApiOperation({ summary: 'Get all group events' })
  async showGroupEvents(
    @Param('slug') slug: string,
    @Query() query: GroupEventsQueryDto,
  ): Promise<EventEntity[]> {
    return await this.groupService.showGroupEvents(slug, query);
  }

  @Public()
  @UseGuards(JWTAuthGuard, VisibilityGuard)
  @Get(':slug/members')
  @ApiOperation({ summary: 'Get all group members' })
  async showGroupMembers(
    @Param('slug') slug: string,
  ): Promise<GroupMemberEntity[]> {
    return this.groupService.showGroupMembers(slug);
  }

  // DEPRECATED: Group discussions endpoint removed
  // Events are handling Matrix chats correctly - groups will be adapted later

  // Join and leave are not @Public(): both act on the caller's own
  // membership, so a missing, bad or expired token gets 401.
  @UseGuards(JWTAuthGuard)
  @Post(':slug/join')
  @ApiOperation({ summary: 'Joining a group through link' })
  async joinGroup(@AuthUser() user: User, @Param('slug') slug: string) {
    return this.groupService.joinGroup(slug, user.id);
  }

  @UseGuards(JWTAuthGuard)
  @Delete(':slug/leave')
  @ApiOperation({ summary: 'Leave a group' })
  async leaveGroup(@AuthUser() user: User, @Param('slug') slug: string) {
    return this.groupService.leaveGroup(slug, user.id);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Delete(':slug/members/:groupMemberId')
  @ApiOperation({ summary: 'Remove a group member' })
  async removeGroupMember(
    @Param('slug') slug: string,
    @Param('groupMemberId') groupMemberId: number,
  ) {
    return this.groupService.removeGroupMember(slug, groupMemberId);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Patch(':slug/members/:groupMemberId')
  @ApiOperation({ summary: 'Update a group member role' })
  async updateGroupMemberRole(
    @Param('slug') slug: string,
    @Param('groupMemberId') groupMemberId: number,
    @Body() updateDto: UpdateGroupMemberRoleDto,
    @AuthUser() user: User,
  ): Promise<GroupMemberEntity> {
    return this.groupService.updateGroupMemberRole(
      slug,
      groupMemberId,
      updateDto,
      user.id,
    );
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Post(':slug/members/:groupMemberId/approve')
  @ApiOperation({ summary: 'Approve a group member' })
  async approveMember(
    @Param('slug') slug: string,
    @Param('groupMemberId') groupMemberId: number,
  ): Promise<GroupMemberEntity> {
    return this.groupService.approveMember(slug, groupMemberId);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ManageMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Delete(':slug/members/:groupMemberId/reject')
  @ApiOperation({ summary: 'Reject a group member' })
  async rejectMember(
    @Param('slug') slug: string,
    @Param('groupMemberId') groupMemberId: number,
  ): Promise<GroupMemberEntity> {
    return this.groupService.rejectMember(slug, groupMemberId);
  }

  @UseGuards(JWTAuthGuard)
  @Public()
  @Get(':slug/recommended-events')
  @ApiOperation({ summary: 'Get similar events for the group' })
  async showGroupRecommendedEvents(
    @Param('slug') slug?: string,
  ): Promise<EventEntity[]> {
    return await this.groupService.showGroupRecommendedEvents(slug);
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ContactMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Post(':slug/admin-message')
  @ApiOperation({
    summary: 'Send admin message to all group members',
    description:
      'Allows group admins to send a message to all group members via email',
  })
  async sendAdminMessage(
    @Param('slug') slug: string,
    @Body() sendAdminMessageDto: SendAdminMessageDto,
    @AuthUser() user: User,
  ) {
    const group = await this.groupService.getGroupBySlug(slug);
    return await this.groupMailService.sendAdminMessageToMembers(
      group,
      user.id,
      sendAdminMessageDto.subject,
      sendAdminMessageDto.message,
      sendAdminMessageDto.targetUserIds,
    );
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ContactMembers],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Post(':slug/admin-message/preview')
  @ApiOperation({
    summary: 'Preview admin message by sending to test email',
    description:
      'Allows group admins to preview the admin message by sending it to a test email address',
  })
  async previewAdminMessage(
    @Param('slug') slug: string,
    @Body() previewAdminMessageDto: PreviewAdminMessageDto,
    @AuthUser() user: User,
  ) {
    const group = await this.groupService.getGroupBySlug(slug);
    await this.groupMailService.previewAdminMessage(
      group,
      user.id,
      previewAdminMessageDto.subject,
      previewAdminMessageDto.message,
      previewAdminMessageDto.testEmail,
      previewAdminMessageDto.targetUserIds,
    );
    return { message: 'Preview email sent successfully' };
  }

  @Permissions({
    context: 'group',
    permissions: [GroupPermission.ContactAdmins],
  })
  @UseGuards(JWTAuthGuard, PermissionsGuard)
  @Post(':slug/contact-admins')
  @ApiOperation({
    summary: 'Send message from member to group admins',
    description: 'Allows group members to send a message to all group admins',
  })
  async contactAdmins(
    @Param('slug') slug: string,
    @Body() contactAdminsDto: ContactAdminsDto,
    @AuthUser() user: User,
  ) {
    const group = await this.groupService.getGroupBySlug(slug);
    return await this.groupMailService.sendMemberContactToAdmins(
      group,
      user.id,
      contactAdminsDto.contactType,
      contactAdminsDto.subject,
      contactAdminsDto.message,
    );
  }

  @Post(':slug/did-follows')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Follow a DID for this group' })
  @ApiBody({ type: CreateGroupDIDFollowDto })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: GroupDIDFollowResponseDto,
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'Already following this DID',
  })
  @UseGuards(JWTAuthGuard)
  async createDidFollow(
    @Param('slug') slug: string,
    @Body() dto: CreateGroupDIDFollowDto,
    @AuthUser() user: User,
  ): Promise<GroupDIDFollowResponseDto> {
    return this.groupDidFollowService.addFollow(slug, dto, user.id);
  }

  @Get(':slug/did-follows')
  @ApiOperation({ summary: 'List DID follows for this group' })
  @ApiResponse({
    status: HttpStatus.OK,
    type: [GroupDIDFollowResponseDto],
  })
  @UseGuards(JWTAuthGuard)
  async listDidFollows(
    @Param('slug') slug: string,
    @AuthUser() user: User,
  ): Promise<GroupDIDFollowResponseDto[]> {
    return this.groupDidFollowService.listFollows(slug, user.id);
  }

  @Delete(':slug/did-follows/:did')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a DID follow from this group' })
  @ApiResponse({ status: HttpStatus.NO_CONTENT })
  @UseGuards(JWTAuthGuard)
  async removeDidFollow(
    @Param('slug') slug: string,
    @Param('did') did: string,
    @AuthUser() user: User,
  ): Promise<void> {
    return this.groupDidFollowService.removeFollow(slug, did, user.id);
  }
}
