import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { lowerCaseTransformer } from '../../utils/transformers/lower-case.transformer';

export class RequestLoginCodeDto {
  @ApiProperty({ example: 'john@example.com', type: String })
  @Transform(lowerCaseTransformer)
  @IsEmail()
  email: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'The flow id from an earlier code request in this browser. Send it when asking for a new code, so the new code replaces the old one in the same flow.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  flowId?: string;
}
