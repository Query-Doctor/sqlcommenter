package com.querydoctor.sqlcommenter.spring.app;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

/** The same customer, read through MyBatis; registered by the starter's scan for {@code @Mapper}. */
@Mapper
public interface CustomerNameMapper {
  @Select("select name from sqlc_spring_customer where id = #{id}")
  String find(long id);

  @Select("select count(*) as mybatis_sessions from sqlc_spring_customer")
  long countSessions();
}
