package com.querydoctor.sqlcommenter.mybatis;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

/** Registered by mybatis-spring-boot-starter's scan for {@code @Mapper} interfaces. */
@Mapper
public interface CustomerMapper {
  @Select("select id, name from sqlc_customer where id = #{id}")
  Customer findCustomer(long id);
}
